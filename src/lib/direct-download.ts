/**
 * Motor de descarga directa por rangos: parte el archivo en trozos pequeños y N workers
 * toman trozos de una cola (varias conexiones al mismo archivo). Pausar = dejar de tomar
 * trozos; los trozos ya bajados se conservan. No depende de APIs de extensión (se prueba
 * con fetch simulado).
 */
import { PauseGate, SpeedMeter, abortError, isAbortError, sleep, withRequestTimeout } from './engine-utils';
import { maskUrl } from './hls-visibility';
import type { HlsProgressInfo, MediaItem } from './types';

/** Conexiones simultáneas al mismo archivo directo. */
export const DIRECT_PARALLEL_THREADS = 3;
/** Tamaño de cada trozo (los workers toman trozos de una cola). */
export const DIRECT_CHUNK_SIZE = 2 * 1024 * 1024;
/** Por debajo de este tamaño no compensa partir: se usa una sola conexión. */
export const DIRECT_MIN_PARALLEL_SIZE = 1024 * 1024;
const DEFAULT_RETRIES = 3;
/** Esperas (ms) ante 401/403/429/503: cada una es un reintento, así que hay hasta 5 reintentos por trozo. */
export const THROTTLE_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000, 15000];
/** El servidor rechaza o limita: se bajan los hilos y se espera más antes de reintentar. */
const THROTTLE_STATUSES = new Set([401, 403, 429, 503]);
/** Mínimo entre dos bajadas de hilos (los hilos que fallan a la vez cuentan como un solo evento). */
const LOWER_DEBOUNCE_MS = 2000;

/** Error HTTP al pedir un trozo. */
export class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = 'HttpStatusError';
  }
}

/** El servidor respondió algo incoherente (no es un fallo de red): reintentar no lo arregla. */
class ChunkProtocolError extends Error {}

/** Fallo final de la descarga directa. `retryable`: HTTP 401/403/429/5xx o red; el job puede conservarse y reintentarse. */
export class DirectDownloadError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DirectDownloadError';
  }
}

export interface RangeProbe {
  /** Tamaño total en bytes. */
  total: number;
  contentType: string | null;
}

export interface Chunk {
  index: number;
  /** Byte inicial (inclusive). */
  start: number;
  /** Byte final (inclusive). */
  end: number;
}

/** Parte `total` bytes en trozos de `chunkSize`; el último es el resto. */
export function planChunks(total: number, chunkSize = DIRECT_CHUNK_SIZE): Chunk[] {
  const chunks: Chunk[] = [];
  for (let start = 0, index = 0; start < total; start += chunkSize, index++) {
    chunks.push({ index, start, end: Math.min(start + chunkSize, total) - 1 });
  }
  return chunks;
}

const CONTENT_RANGE = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i;

function parseContentRange(value: string | null): { start: number; end: number; total: number } | null {
  const m = value ? CONTENT_RANGE.exec(value.trim()) : null;
  if (!m) return null;
  return { start: Number(m[1]), end: Number(m[2]), total: Number(m[3]) };
}

/** Resultado del sondeo: usable, sin soporte (definitivo) o fallo pasajero de red/HTTP (se puede reintentar). */
export type ProbeResult = { kind: 'ok'; probe: RangeProbe } | { kind: 'unsupported' } | { kind: 'transient' };

/** HTTP que suele ser pasajero o de sesión: no dice nada sobre si el servidor soporta rangos. */
function isTransientStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

/**
 * Sondea con `Range: bytes=0-0`. `unsupported`: el servidor respondió pero sin rangos coherentes, con tamaño
 * desconocido o menor al mínimo, o comprimido. `transient`: fallo de red, timeout o HTTP 401/403/429/5xx.
 * Solo propaga la cancelación.
 */
export async function probeRangesDetailed(url: string, opts: { signal: AbortSignal; fetchFn?: typeof fetch }): Promise<ProbeResult> {
  const fetchFn = opts.fetchFn ?? fetch.bind(globalThis);
  try {
    const res = await withRequestTimeout(opts.signal, async (signal) => {
      const r = await fetchFn(url, { credentials: 'include', signal, headers: { Range: 'bytes=0-0' } });
      // No hace falta el cuerpo (si el servidor ignoró Range sería el archivo completo).
      await r.body?.cancel().catch(() => undefined);
      return r;
    });
    if (isTransientStatus(res.status)) return { kind: 'transient' };
    if (res.status !== 206) return { kind: 'unsupported' };
    if (res.headers.get('accept-ranges')?.toLowerCase() === 'none') return { kind: 'unsupported' };
    const encoding = res.headers.get('content-encoding');
    if (encoding && encoding.toLowerCase() !== 'identity') return { kind: 'unsupported' };
    const range = parseContentRange(res.headers.get('content-range'));
    if (!range || range.start !== 0 || range.end !== 0) return { kind: 'unsupported' };
    if (!Number.isSafeInteger(range.total) || range.total < DIRECT_MIN_PARALLEL_SIZE) return { kind: 'unsupported' };
    return { kind: 'ok', probe: { total: range.total, contentType: res.headers.get('content-type') } };
  } catch (e) {
    if (isAbortError(e) || opts.signal.aborted) throw abortError();
    return { kind: 'transient' };
  }
}

/**
 * Comprueba si el servidor soporta rangos pidiendo `bytes=0-0`. Devuelve null (=> usar una sola
 * conexión) en cualquier caso que no sea un sondeo válido. Solo propaga la cancelación.
 */
export async function probeRanges(url: string, opts: { signal: AbortSignal; fetchFn?: typeof fetch }): Promise<RangeProbe | null> {
  const r = await probeRangesDetailed(url, opts);
  return r.kind === 'ok' ? r.probe : null;
}

export const FRESH_URL_TRANSIENT_MESSAGE =
  'No se pudo verificar la URL nueva por un fallo de red o del servidor. Los trozos descargados se conservan: pulsa Reintentar.';
export const FRESH_URL_UNSUPPORTED_MESSAGE =
  'La URL nueva no permite verificar que sea el mismo archivo; no se mezclan datos. Vuelve a descargar.';
export const FRESH_URL_SIZE_MESSAGE = 'La URL nueva apunta a un archivo de otro tamaño; no se mezclan datos. Vuelve a descargar.';

/**
 * Valida una URL fresca antes de reutilizar trozos ya bajados: debe sondear bien y tener EXACTAMENTE el mismo
 * tamaño total. Fallo pasajero -> error reintentable (los trozos se conservan y no se cambia de URL);
 * respuesta distinta -> error no reintentable (el llamador libera los trozos).
 */
export async function verifyFreshUrl(url: string, expectedTotal: number, opts: { signal: AbortSignal; fetchFn?: typeof fetch }): Promise<RangeProbe> {
  const r = await probeRangesDetailed(url, opts);
  if (r.kind === 'transient') throw new DirectDownloadError(FRESH_URL_TRANSIENT_MESSAGE, true);
  if (r.kind === 'unsupported') throw new DirectDownloadError(FRESH_URL_UNSUPPORTED_MESSAGE, false);
  if (r.probe.total !== expectedTotal) throw new DirectDownloadError(FRESH_URL_SIZE_MESSAGE, false);
  return r.probe;
}

export interface DirectDownloadOptions {
  url: string;
  total: number;
  signal: AbortSignal;
  contentType?: string | null;
  fetchFn?: typeof fetch;
  threads?: number;
  chunkSize?: number;
  /** Reintentos ante errores que no son de rechazo/limitación (default 3). */
  retries?: number;
  /** Base del backoff exponencial en ms (default 500). */
  backoffMs?: number;
  /** Esperas ante 401/403/429/503 (default 1, 2, 4, 8 y 15 s). */
  throttleDelaysMs?: readonly number[];
  /** Mínimo entre dos bajadas de hilos (default 2 s). */
  lowerDebounceMs?: number;
  gate?: PauseGate;
  onProgress?: (p: HlsProgressInfo) => void;
  /** Una línea de diagnóstico por cada error HTTP de un trozo (URL ya enmascarada). */
  onDiagnostic?: (line: string) => void;
  /** Se bajaron los hilos activos (por 401/403/429/503). */
  onThreadsLowered?: (threads: number) => void;
  /**
   * Trozos ya descargados (índice -> bytes). Los trozos presentes no se piden; los que se bajan se
   * añaden al mapa, así el llamador conserva lo hecho aunque la descarga falle.
   */
  completed?: Map<number, Uint8Array>;
}

export interface FailureContext {
  url: string;
  chunk: Chunk;
  chunkCount: number;
  elapsedMs: number;
  bytes: number;
  threads: number;
}

function isTextual(contentType: string | null): boolean {
  return !!contentType && /^(text\/|application\/(json|xml|xhtml))|\+(json|xml)/i.test(contentType);
}

/**
 * Línea de diagnóstico de un trozo rechazado. URL con la query enmascarada; nunca cookies. El cuerpo
 * (primeros 200 caracteres) solo se incluye si es texto: puede explicar el motivo ("sesión caducada").
 */
export async function describeChunkFailure(res: Response, c: FailureContext): Promise<string> {
  const h = (name: string): string => res.headers.get(name) ?? '-';
  let body = '';
  if (isTextual(res.headers.get('content-type'))) {
    body = await res
      .text()
      .then((t) => t.replace(/\s+/g, ' ').trim().slice(0, 200))
      .catch(() => '');
  }
  return (
    `[video-grabber] trozo ${c.chunk.index + 1}/${c.chunkCount} HTTP ${res.status} ` +
    `t=${Math.round(c.elapsedMs / 1000)}s bytes=${c.bytes} hilos=${c.threads} ` +
    `retry-after=${h('retry-after')} www-authenticate=${h('www-authenticate')} ` +
    `content-type=${h('content-type')} content-length=${h('content-length')} ` +
    `url=${maskUrl(c.url)}` +
    (body ? ` cuerpo="${body}"` : '')
  );
}

interface ChunkCtx {
  signal: AbortSignal;
  fetchFn: typeof fetch;
  retries: number;
  backoffMs: number;
  throttleDelaysMs: readonly number[];
  /** Diagnóstico de un trozo rechazado (devuelve la línea ya compuesta). */
  diagnose: (res: Response, chunk: Chunk) => Promise<void>;
  onThrottle: () => void;
  /** Antes de esperar un reintento (señal de vida para el watchdog). */
  onWait: () => void;
  /** Una petición respondió (latido para el watchdog, aunque el trozo aún no esté completo). */
  onActivity: () => void;
}

function isRetryableStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 429 || status >= 500;
}

function failureFor(chunk: Chunk, e: unknown): DirectDownloadError {
  const n = chunk.index + 1;
  if (e instanceof HttpStatusError) {
    const message =
      e.status === 401 || e.status === 403
        ? `El servidor rechazó el trozo ${n} (HTTP ${e.status}). Puede que la sesión o el token de la URL haya caducado: vuelve a reproducir el video en la página y pulsa Reintentar.`
        : `No se pudo descargar el trozo ${n} (HTTP ${e.status})`;
    return new DirectDownloadError(message, isRetryableStatus(e.status), e.status);
  }
  const reason = e instanceof Error ? e.message : 'error de red';
  return new DirectDownloadError(`No se pudo descargar el trozo ${n} (${reason})`, !(e instanceof ChunkProtocolError));
}

async function fetchChunk(url: string, chunk: Chunk, total: number, c: ChunkCtx): Promise<Uint8Array> {
  const expected = chunk.end - chunk.start + 1;
  let lastError: unknown;
  let otherFailures = 0;
  let throttleFailures = 0;
  for (;;) {
    if (c.signal.aborted) throw abortError();
    try {
      return await withRequestTimeout(c.signal, async (signal) => {
        const res = await c.fetchFn(url, {
          credentials: 'include',
          signal,
          headers: { Range: `bytes=${chunk.start}-${chunk.end}` },
        });
        c.onActivity();
        if (res.status !== 206) {
          if (res.ok) throw new ChunkProtocolError('el servidor ignoró el rango');
          await c.diagnose(res, chunk);
          throw new HttpStatusError(res.status);
        }
        const range = parseContentRange(res.headers.get('content-range'));
        if (!range || range.start !== chunk.start || range.end !== chunk.end || range.total !== total) {
          throw new ChunkProtocolError('Content-Range inesperado');
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length !== expected) throw new Error('tamaño de trozo inesperado');
        return buf;
      });
    } catch (e) {
      if (isAbortError(e) || c.signal.aborted) throw abortError();
      lastError = e;
      let delay: number;
      if (e instanceof HttpStatusError && THROTTLE_STATUSES.has(e.status)) {
        c.onThrottle();
        throttleFailures++;
        const d = c.throttleDelaysMs[throttleFailures - 1];
        if (d === undefined) break;
        delay = d;
      } else {
        otherFailures++;
        if (otherFailures > c.retries) break;
        delay = c.backoffMs * 2 ** (otherFailures - 1);
      }
      c.onWait();
      await sleep(delay, c.signal);
    }
  }
  throw failureFor(chunk, lastError);
}

/**
 * Pide al servidor la misma ruta con otro token: de entre los medios de la pestaña elige el directo
 * con mismo origen y ruta (`pathname`) y URL distinta, detectado después de la descarga original (o
 * de la URL en uso, si se conoce). Es solo una pista: el motor valida que el tamaño coincida.
 */
export function pickFreshUrl(items: readonly MediaItem[], currentUrl: string, createdAt: number): string | undefined {
  let current: URL;
  try {
    current = new URL(currentUrl);
  } catch {
    return undefined;
  }
  const since = Math.max(createdAt, items.find((i) => i.url === currentUrl)?.timestamp ?? 0);
  let best: MediaItem | undefined;
  for (const item of items) {
    if (item.kind !== 'direct' || item.url === currentUrl || item.timestamp <= since) continue;
    try {
      const u = new URL(item.url);
      if (u.origin !== current.origin || u.pathname !== current.pathname) continue;
    } catch {
      continue;
    }
    if (!best || item.timestamp > best.timestamp) best = item;
  }
  return best?.url;
}

/**
 * Latidos: además del progreso al terminar cada trozo, el motor emite `onProgress` (aunque no cambien los
 * bytes) al recibir cabeceras, al bajar hilos y antes de cada espera de reintento (también tras un timeout).
 * Así el watchdog (STALL_THRESHOLD_MS = 2 x REQUEST_TIMEOUT_MS) no confunde una conexión lenta con un cuelgue.
 */
/** Descarga `url` en trozos en paralelo y los ensambla en orden. `segments*` cuentan trozos. */
export async function downloadDirect(opts: DirectDownloadOptions): Promise<Blob> {
  const { signal, url, total, gate } = opts;
  if (signal.aborted) throw abortError();
  const controller = new AbortController();
  const chunks = planChunks(total, opts.chunkSize ?? DIRECT_CHUNK_SIZE);
  const completed = opts.completed ?? new Map<number, Uint8Array>();
  const meter = new SpeedMeter();
  const startedAt = Date.now();
  let done = 0;
  let received = 0;
  for (const part of completed.values()) {
    done++;
    received += part.length;
  }
  let next = 0;
  let inFlight = 0;
  let limit = Math.max(1, opts.threads ?? DIRECT_PARALLEL_THREADS);
  let lastLowerAt = -Infinity;
  const debounce = opts.lowerDebounceMs ?? LOWER_DEBOUNCE_MS;

  const emit = (phase: HlsProgressInfo['phase']): void => {
    const speed = meter.sample(received, gate?.paused === true && phase === 'downloading');
    opts.onProgress?.({ segmentsDone: done, segmentsTotal: chunks.length, bytes: received, bytesTotal: total, speed, phase });
  };
  emit('downloading');

  const ctx: ChunkCtx = {
    signal: controller.signal,
    fetchFn: opts.fetchFn ?? fetch.bind(globalThis),
    retries: opts.retries ?? DEFAULT_RETRIES,
    backoffMs: opts.backoffMs ?? 500,
    throttleDelaysMs: opts.throttleDelaysMs ?? THROTTLE_DELAYS_MS,
    diagnose: async (res, chunk) => {
      if (!opts.onDiagnostic) return;
      opts.onDiagnostic(await describeChunkFailure(res, { url, chunk, chunkCount: chunks.length, elapsedMs: Date.now() - startedAt, bytes: received, threads: inFlight }));
    },
    onActivity: () => emit('downloading'),
    onThrottle: () => {
      emit('downloading'); // latido: el servidor responde aunque rechace
      const now = Date.now();
      if (limit <= 1 || now - lastLowerAt < debounce) return;
      lastLowerAt = now;
      limit--;
      opts.onThreadsLowered?.(limit);
    },
    onWait: () => emit('downloading'),
  };

  const onAbort = (): void => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });

  const worker = async (w: number): Promise<void> => {
    while (!controller.signal.aborted) {
      // Pausa: no se toma ningún trozo nuevo hasta reanudar; los ya descargados se conservan.
      if (gate) await gate.wait(controller.signal);
      // Si el servidor rechazó la concurrencia, los hilos sobrantes terminan tras su trozo actual.
      if (w >= limit) return;
      const i = next++;
      const chunk = chunks[i];
      if (!chunk) return;
      if (completed.has(i)) continue;
      inFlight++;
      try {
        completed.set(i, await fetchChunk(url, chunk, total, ctx));
      } finally {
        inFlight--;
      }
      received += chunk.end - chunk.start + 1;
      done++;
      emit('downloading');
    }
  };
  try {
    await Promise.all(
      Array.from({ length: Math.min(limit, chunks.length) }, (_, w) =>
        worker(w).catch((e: unknown) => {
          controller.abort(); // detiene al resto de workers
          throw e;
        }),
      ),
    );
  } catch (e) {
    if (signal.aborted) throw abortError();
    throw e;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  if (signal.aborted) throw abortError();

  emit('assembling');
  const parts = chunks.map((c) => {
    const r = completed.get(c.index);
    if (!r) throw new Error('Falta un trozo al ensamblar');
    return r;
  });
  return new Blob(parts as BlobPart[], { type: opts.contentType || 'application/octet-stream' });
}
