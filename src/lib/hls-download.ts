/**
 * Motor de descarga HLS: baja segmentos con concurrencia/reintentos, descifra AES-128
 * y ensambla un Blob. No depende de APIs de extensión (se prueba con fetch simulado).
 */
import { type ByteRange, type HlsKey, type MediaPlaylist, HlsError, parsePlaylist } from './hls';
import { PauseGate, SpeedMeter, abortError, isAbortError, sleep, withRequestTimeout } from './engine-utils';
import { maskUrl } from './hls-visibility';
import { mergeFmp4 } from './fmp4-merge';
import { transmuxTsToMp4 } from './transmux';
import type { HlsProgressInfo } from './types';

export interface HlsDownloadOptions {
  variantUrl: string;
  /** Playlist de la pista de audio separada; si viene, se baja con el mismo motor y se une al video. */
  audioUrl?: string | null;
  signal: AbortSignal;
  fetchFn?: typeof fetch;
  concurrency?: number;
  /** Compuerta de pausa: al pausar no se lanzan segmentos nuevos (los en vuelo terminan). */
  gate?: PauseGate;
  retries?: number;
  /** Base del backoff exponencial en ms (default 500). */
  backoffMs?: number;
  onProgress?: (p: HlsProgressInfo) => void;
  /** Transmux TS -> MP4 (inyectable para tests). */
  transmux?: (segments: Uint8Array[]) => Uint8Array[];
  /** Unión de dos fMP4 (inyectable para tests). */
  merge?: (video: Uint8Array[], audio: Uint8Array[]) => Uint8Array[];
}

export interface HlsDownloadResult {
  blob: Blob;
  ext: 'mp4' | 'ts';
  warning?: string;
}

/**
 * Segmentos HLS descargados en paralelo por descarga. Con hasta MAX_CONCURRENT_DOWNLOADS descargas
 * simultáneas, el máximo de conexiones abiertas es MAX_CONCURRENT_DOWNLOADS * HLS_SEGMENT_CONCURRENCY.
 */
export const HLS_SEGMENT_CONCURRENCY = 5;
export const DEFAULT_CONCURRENCY = HLS_SEGMENT_CONCURRENCY;

export { isAbortError };
export const DEFAULT_RETRIES = 3;

async function fetchBytes(
  url: string,
  range: ByteRange | null,
  o: Required<Pick<HlsDownloadOptions, 'signal' | 'retries' | 'backoffMs'>> & { fetchFn: typeof fetch; onActivity?: () => void },
): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= o.retries; attempt++) {
    if (o.signal.aborted) throw abortError();
    try {
      const headers: Record<string, string> = {};
      if (range) headers['Range'] = `bytes=${range.offset}-${range.offset + range.length - 1}`;
      return await withRequestTimeout(o.signal, async (signal) => {
        const res = await o.fetchFn(url, { credentials: 'include', signal, headers });
        o.onActivity?.(); // latido para el watchdog
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        // Si el servidor ignoró Range (200) recortamos nosotros.
        return range && res.status === 200 ? buf.slice(range.offset, range.offset + range.length) : buf;
      });
    } catch (e) {
      if (isAbortError(e) || o.signal.aborted) throw abortError();
      lastError = e;
      if (attempt < o.retries) {
        o.onActivity?.(); // latido: fallo/timeout y reintento programado
        await sleep(o.backoffMs * 2 ** attempt, o.signal);
      }
    }
  }
  const reason = lastError instanceof Error ? lastError.message : 'error de red';
  // La URL puede llevar tokens: el mensaje acaba en el popup y en storage.session.
  throw new Error(`No se pudo descargar ${maskUrl(url)} (${reason})`);
}

async function decrypt(data: Uint8Array, key: HlsKey, keys: Map<string, Promise<CryptoKey>>, load: (uri: string) => Promise<CryptoKey>): Promise<Uint8Array> {
  let p = keys.get(key.uri);
  if (!p) {
    p = load(key.uri);
    keys.set(key.uri, p);
  }
  const cryptoKey = await p;
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: key.iv as BufferSource }, cryptoKey, data as BufferSource);
  return new Uint8Array(plain);
}

interface Track {
  media: MediaPlaylist;
  init: Uint8Array | null;
  parts: Uint8Array[];
}

export async function downloadHls(opts: HlsDownloadOptions): Promise<HlsDownloadResult> {
  const { signal, variantUrl } = opts;
  const o: Parameters<typeof fetchBytes>[2] = {
    signal,
    fetchFn: opts.fetchFn ?? fetch.bind(globalThis),
    retries: opts.retries ?? DEFAULT_RETRIES,
    backoffMs: opts.backoffMs ?? 500,
    onActivity: () => emit('downloading'),
  };
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const transmux = opts.transmux ?? transmuxTsToMp4;
  const merge = opts.merge ?? mergeFmp4;

  // 1. Playlists de medios (video y, si hay, audio): el progreso es un solo total.
  const loadMedia = async (url: string): Promise<MediaPlaylist> => {
    const text = await withRequestTimeout(signal, async (s) => {
      const res = await o.fetchFn(url, { credentials: 'include', signal: s });
      if (!res.ok) throw new Error(`No se pudo leer la playlist (HTTP ${res.status})`);
      return res.text();
    });
    const playlist = parsePlaylist(text, url); // rechaza DRM (SAMPLE-AES) también en la pista de audio
    if (playlist.type !== 'media') throw new HlsError('La URL elegida es una master playlist; elige una calidad.', 'invalid');
    return playlist;
  };
  const videoMedia = await loadMedia(variantUrl);
  const audioMedia = opts.audioUrl ? await loadMedia(opts.audioUrl) : null;

  // 2. Descarga de segmentos
  const keyCache = new Map<string, Promise<CryptoKey>>();
  const loadKey = async (uri: string): Promise<CryptoKey> => {
    const raw = await fetchBytes(uri, null, o);
    return crypto.subtle.importKey('raw', raw as BufferSource, 'AES-CBC', false, ['decrypt']);
  };
  const fetchPart = async (url: string, range: ByteRange | null, key: HlsKey | null): Promise<Uint8Array> => {
    const bytes = await fetchBytes(url, range, o);
    progressBytes += bytes.length;
    return key ? decrypt(bytes, key, keyCache, loadKey) : bytes;
  };

  const total = videoMedia.segments.length + (audioMedia?.segments.length ?? 0);
  let done = 0;
  let progressBytes = 0;
  const meter = new SpeedMeter();
  const gate = opts.gate;
  const emit = (phase: HlsProgressInfo['phase']): void => {
    const speed = meter.sample(progressBytes, gate?.paused === true && phase === 'downloading');
    opts.onProgress?.({ segmentsDone: done, segmentsTotal: total, bytes: progressBytes, speed, phase });
  };
  emit('downloading');

  const downloadTrack = async (media: MediaPlaylist): Promise<Track> => {
    const count = media.segments.length;
    const init = media.initSegment ? await fetchPart(media.initSegment.url, media.initSegment.byteRange, media.initSegment.key) : null;
    const results: (Uint8Array | undefined)[] = new Array<Uint8Array | undefined>(count);
    let next = 0;
    const controller = new AbortController();
    const onAbort = (): void => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const inner = { ...o, signal: controller.signal };
    const worker = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        // Pausa: no se toma ningún segmento nuevo hasta reanudar (los ya descargados se conservan).
        if (gate) await gate.wait(controller.signal);
        const i = next++;
        if (i >= count) return;
        const seg = media.segments[i];
        if (!seg) return;
        const bytes = await fetchBytes(seg.url, seg.byteRange, inner);
        progressBytes += bytes.length;
        results[i] = seg.key ? await decrypt(bytes, seg.key, keyCache, loadKey) : bytes;
        done++;
        emit('downloading');
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(concurrency, count) }, () => worker().catch((e: unknown) => {
        controller.abort(); // detiene al resto de workers
        throw e;
      })));
    } catch (e) {
      if (signal.aborted) throw abortError();
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted) throw abortError();
    const parts = results.map((r) => {
      if (!r) throw new Error('Falta un segmento al ensamblar');
      return r;
    });
    return { media, init, parts };
  };

  const video = await downloadTrack(videoMedia);
  const audio = audioMedia ? await downloadTrack(audioMedia) : null;

  // 3. Ensamblado
  emit('assembling');
  /** Cada pista como fMP4 concatenable (init + fragmentos); el TS se transmuxa por separado. */
  const asFmp4 = (t: Track): Uint8Array[] => (t.media.isFmp4 ? (t.init ? [t.init, ...t.parts] : t.parts) : transmux(t.parts));

  const videoOnly = (): HlsDownloadResult => {
    if (video.media.isFmp4) {
      return { blob: new Blob(asFmp4(video) as BlobPart[], { type: 'video/mp4' }), ext: 'mp4' };
    }
    try {
      const mp4 = transmux(video.parts);
      return { blob: new Blob(mp4 as BlobPart[], { type: 'video/mp4' }), ext: 'mp4' };
    } catch (e) {
      const reason = e instanceof Error ? e.message : 'error desconocido';
      return {
        blob: new Blob(video.parts as BlobPart[], { type: 'video/mp2t' }),
        ext: 'ts',
        warning: `No se pudo convertir a MP4 (${reason}); se guardó como .ts.`,
      };
    }
  };

  if (!audio) return videoOnly();
  try {
    const merged = merge(asFmp4(video), asFmp4(audio));
    return { blob: new Blob(merged as BlobPart[], { type: 'video/mp4' }), ext: 'mp4' };
  } catch (e) {
    // La descarga no se pierde: se entrega el video sin audio con un aviso (no es un error).
    const reason = e instanceof Error ? e.message : 'error desconocido';
    const fallback = videoOnly();
    const warning = [`No se pudo unir el audio (${reason}); se guardó solo el video.`, fallback.warning].filter(Boolean).join(' ');
    return { ...fallback, warning };
  }
}
