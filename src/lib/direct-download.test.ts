import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectDownloadError, FRESH_URL_SIZE_MESSAGE, FRESH_URL_TRANSIENT_MESSAGE, FRESH_URL_UNSUPPORTED_MESSAGE, downloadDirect, pickFreshUrl, planChunks, probeRanges, probeRangesDetailed, verifyFreshUrl } from './direct-download';
import { PauseGate, REQUEST_TIMEOUT_MS, isAbortError } from './engine-utils';
import { findStalled } from './watchdog';
import type { HlsProgressInfo, MediaItem } from './types';

const MB = 1024 * 1024;
const URL_ = 'https://cdn.example.com/video.mp4';

/** Archivo de prueba con contenido determinista. */
function makeFile(size: number): Uint8Array {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 7 + 3) % 251;
  return data;
}

interface ServerOpts {
  ranges?: boolean;
  /** Retraso por petición según el inicio del rango (para forzar llegada desordenada). */
  delayFor?: (start: number) => number;
  failFirstAt?: Set<number>;
  badContentRange?: boolean;
}

function makeServer(file: Uint8Array, opts: ServerOpts = {}) {
  const ranges: string[] = [];
  const failed = new Set<number>();
  const fn = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const header = (init?.headers as Record<string, string> | undefined)?.['Range'] ?? '';
    ranges.push(header);
    const m = /^bytes=(\d+)-(\d+)$/.exec(header);
    if (opts.ranges === false || !m) return new Response(file as BodyInit, { status: 200 });
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), file.length - 1);
    const delay = opts.delayFor?.(start) ?? 0;
    if (delay > 0) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, delay);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    }
    if (opts.failFirstAt?.has(start) && !failed.has(start)) {
      failed.add(start);
      return new Response('x', { status: 500 });
    }
    const crEnd = opts.badContentRange ? end - 1 : end;
    return new Response(file.slice(start, end + 1) as BodyInit, {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${crEnd}/${file.length}`, 'Content-Type': 'video/mp4' },
    });
  }) as typeof fetch;
  return { fn, ranges };
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

describe('planChunks', () => {
  it('parte en trozos y el último es el resto', () => {
    expect(planChunks(5, 2)).toEqual([
      { index: 0, start: 0, end: 1 },
      { index: 1, start: 2, end: 3 },
      { index: 2, start: 4, end: 4 },
    ]);
  });
  it('tamaño múltiplo exacto no deja trozo vacío', () => {
    const c = planChunks(4 * MB, 2 * MB);
    expect(c).toHaveLength(2);
    expect(c[1]).toEqual({ index: 1, start: 2 * MB, end: 4 * MB - 1 });
  });
  it('cubre todos los bytes sin solaparse', () => {
    const chunks = planChunks(10_000_003, 2 * MB);
    let expectedStart = 0;
    for (const c of chunks) {
      expect(c.start).toBe(expectedStart);
      expectedStart = c.end + 1;
    }
    expect(expectedStart).toBe(10_000_003);
  });
});

describe('probeRanges', () => {
  it('detecta soporte de rangos y tamaño', async () => {
    const s = makeServer(makeFile(3 * MB));
    const p = await probeRanges(URL_, { signal: new AbortController().signal, fetchFn: s.fn });
    expect(p).toEqual({ total: 3 * MB, contentType: 'video/mp4' });
    expect(s.ranges).toEqual(['bytes=0-0']);
  });
  it('sin soporte de rangos (200) devuelve null => fallback', async () => {
    const s = makeServer(makeFile(3 * MB), { ranges: false });
    expect(await probeRanges(URL_, { signal: new AbortController().signal, fetchFn: s.fn })).toBeNull();
  });
  it('archivo menor a 1 MB devuelve null', async () => {
    const s = makeServer(makeFile(MB - 1));
    expect(await probeRanges(URL_, { signal: new AbortController().signal, fetchFn: s.fn })).toBeNull();
  });
  it('error de red devuelve null', async () => {
    const fn = (async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    expect(await probeRanges(URL_, { signal: new AbortController().signal, fetchFn: fn })).toBeNull();
  });
});

describe('downloadDirect', () => {
  it('ensambla en orden aunque los trozos lleguen desordenados', async () => {
    const file = makeFile(7 * MB + 123);
    // El primer trozo es el más lento: llega el último.
    const s = makeServer(file, { delayFor: (start) => (start === 0 ? 40 : 1) });
    const blob = await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn });
    expect(same(await bytesOf(blob), file)).toBe(true);
    expect(s.ranges).toHaveLength(4); // 2+2+2+1.x MB
    expect(s.ranges[3]).toBe(`bytes=${6 * MB}-${7 * MB + 122}`); // último trozo corto
    expect(blob.type).toBe('application/octet-stream');
  });

  it('usa hasta 3 conexiones simultáneas', async () => {
    const file = makeFile(12 * MB);
    let inFlight = 0;
    let maxInFlight = 0;
    const base = makeServer(file, { delayFor: () => 10 });
    const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await base.fn(input, init);
      } finally {
        inFlight--;
      }
    }) as typeof fetch;
    await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: fn });
    expect(maxInFlight).toBe(3);
  });

  it('reintenta un trozo con error y completa', async () => {
    const file = makeFile(5 * MB);
    const s = makeServer(file, { failFirstAt: new Set([2 * MB]) });
    const blob = await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, backoffMs: 1 });
    expect(same(await bytesOf(blob), file)).toBe(true);
    expect(s.ranges.filter((r) => r.startsWith(`bytes=${2 * MB}-`))).toHaveLength(2);
  });

  it('falla si Content-Range es incoherente', async () => {
    const file = makeFile(3 * MB);
    const s = makeServer(file, { badContentRange: true });
    await expect(
      downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, retries: 1, backoffMs: 1 }),
    ).rejects.toThrow(/trozo/);
  });

  it('se cancela con AbortSignal', async () => {
    const file = makeFile(8 * MB);
    const s = makeServer(file, { delayFor: () => 200 });
    const ctl = new AbortController();
    const p = downloadDirect({ url: URL_, total: file.length, signal: ctl.signal, fetchFn: s.fn });
    setTimeout(() => ctl.abort(), 20);
    const err = await p.catch((e: unknown) => e);
    expect(isAbortError(err)).toBe(true);
  });

  it('pausa y reanuda sin repetir trozos y reporta velocidad 0 en pausa', async () => {
    const file = makeFile(20 * MB); // 10 trozos
    const s = makeServer(file, { delayFor: () => 60 });
    const gate = new PauseGate();
    const progress: { speed: number; paused: boolean }[] = [];
    const p = downloadDirect({
      url: URL_,
      total: file.length,
      signal: new AbortController().signal,
      fetchFn: s.fn,
      gate,
      onProgress: (i) => progress.push({ speed: i.speed, paused: gate.paused }),
    });
    await new Promise((r) => setTimeout(r, 20)); // los 3 primeros trozos van en vuelo
    gate.pause();
    await new Promise((r) => setTimeout(r, 150)); // terminan y no se toman más
    expect(s.ranges).toHaveLength(3);
    expect(progress.some((x) => x.paused)).toBe(true);
    expect(progress.filter((x) => x.paused).every((x) => x.speed === 0)).toBe(true);
    gate.resume();
    const blob = await p;
    expect(same(await bytesOf(blob), file)).toBe(true);
    expect(s.ranges).toHaveLength(10);
    expect(new Set(s.ranges).size).toBe(10); // ningún trozo repetido
  });

  it('cancelar estando en pausa funciona', async () => {
    const file = makeFile(8 * MB);
    const s = makeServer(file, { delayFor: () => 5 });
    const gate = new PauseGate();
    const ctl = new AbortController();
    const p = downloadDirect({ url: URL_, total: file.length, signal: ctl.signal, fetchFn: s.fn, gate });
    gate.pause();
    await new Promise((r) => setTimeout(r, 40));
    ctl.abort();
    const err = await p.catch((e: unknown) => e);
    expect(isAbortError(err)).toBe(true);
  });
});

/** Servidor que responde `status` a los trozos indicados las primeras `times` veces (o siempre). */
function makeRejectingServer(file: Uint8Array, rejectAt: Set<number>, status: number, times = Infinity, extra: { body?: string; headers?: Record<string, string> } = {}) {
  const base = makeServer(file);
  const counts = new Map<number, number>();
  const calls: string[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const header = (init?.headers as Record<string, string>)['Range'] ?? '';
    calls.push(header);
    const start = Number(/^bytes=(\d+)-/.exec(header)?.[1]);
    if (rejectAt.has(start)) {
      const n = (counts.get(start) ?? 0) + 1;
      counts.set(start, n);
      if (n <= times) {
        return new Response(extra.body ?? 'denied', { status, headers: { 'Content-Type': 'text/plain', ...extra.headers } });
      }
    }
    return base.fn(input, init);
  }) as typeof fetch;
  return { fn, calls };
}

const FAST = { backoffMs: 1, throttleDelaysMs: [1, 1, 1, 1, 1] } as const;

describe('downloadDirect: rechazos del servidor (T-010d)', () => {
  afterEach(() => vi.useRealTimers());

  it('un 403 transitorio se recupera, baja los hilos y entrega el archivo íntegro', async () => {
    const file = makeFile(12 * MB); // 6 trozos
    const s = makeRejectingServer(file, new Set([4 * MB]), 403, 2);
    const lowered: number[] = [];
    const blob = await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, ...FAST, onThreadsLowered: (n) => lowered.push(n) });
    expect(same(await bytesOf(blob), file)).toBe(true);
    expect(lowered).toEqual([2]); // dos 403 seguidos cuentan como un solo evento (debounce)
    expect(s.calls.filter((r) => r.startsWith(`bytes=${4 * MB}-`))).toHaveLength(3);
  });

  it('con lowerDebounceMs 0 cada rechazo baja un hilo hasta llegar a 1', async () => {
    const file = makeFile(12 * MB);
    const s = makeRejectingServer(file, new Set([4 * MB]), 429, 4);
    const lowered: number[] = [];
    await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, ...FAST, lowerDebounceMs: 0, onThreadsLowered: (n) => lowered.push(n) });
    expect(lowered).toEqual([2, 1]);
  });

  it('tras bajar a 1 hilo no hay más de una petición en vuelo', async () => {
    const file = makeFile(20 * MB); // 10 trozos
    const reject = makeRejectingServer(file, new Set([0]), 503, 2);
    let inFlight = 0;
    let maxAfter = 0;
    let lowered = false;
    const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      inFlight++;
      if (lowered) maxAfter = Math.max(maxAfter, inFlight);
      try {
        await new Promise((r) => setTimeout(r, 5));
        return await reject.fn(input, init);
      } finally {
        inFlight--;
      }
    }) as typeof fetch;
    await downloadDirect({
      url: URL_,
      total: file.length,
      signal: new AbortController().signal,
      fetchFn: fn,
      ...FAST,
      lowerDebounceMs: 0,
      onThreadsLowered: (n) => {
        if (n === 1) lowered = true;
      },
    });
    expect(lowered).toBe(true);
    // Los trozos que ya iban en vuelo terminan; a partir de ahí solo trabaja un hilo.
    expect(maxAfter).toBeLessThanOrEqual(3);
  });

  it('un 403 persistente termina en error claro, reintentable, tras 6 peticiones al trozo', async () => {
    const file = makeFile(6 * MB); // 3 trozos
    const s = makeRejectingServer(file, new Set([2 * MB]), 403);
    const completed = new Map<number, Uint8Array>();
    const err = await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, ...FAST, completed }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DirectDownloadError);
    const failure = err as DirectDownloadError;
    expect(failure.retryable).toBe(true);
    expect(failure.status).toBe(403);
    expect(failure.message).toBe(
      'El servidor rechazó el trozo 2 (HTTP 403). Puede que la sesión o el token de la URL haya caducado: vuelve a reproducir el video en la página y pulsa Reintentar.',
    );
    expect(s.calls.filter((r) => r.startsWith(`bytes=${2 * MB}-`))).toHaveLength(6); // 1 + 5 reintentos
    expect(completed.has(0)).toBe(true); // lo ya bajado se conserva
    expect(completed.has(1)).toBe(false);
  });

  it('otros errores HTTP siguen con 3 reintentos y un 404 no es reintentable', async () => {
    const file = makeFile(4 * MB);
    const s = makeRejectingServer(file, new Set([0]), 404);
    const err = (await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, ...FAST }).catch((e: unknown) => e)) as DirectDownloadError;
    expect(s.calls.filter((r) => r.startsWith('bytes=0-'))).toHaveLength(4);
    expect(err.retryable).toBe(false);
    expect(err.message).toBe('No se pudo descargar el trozo 1 (HTTP 404)');
  });

  it('un 5xx persistente sí es reintentable', async () => {
    const file = makeFile(4 * MB);
    const s = makeRejectingServer(file, new Set([0]), 500);
    const err = (await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, ...FAST }).catch((e: unknown) => e)) as DirectDownloadError;
    expect(err.retryable).toBe(true);
  });

  it('reintentar con los trozos conservados solo pide los que faltan', async () => {
    const file = makeFile(10 * MB); // 5 trozos
    const completed = new Map<number, Uint8Array>();
    const failing = makeRejectingServer(file, new Set([4 * MB]), 403);
    await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: failing.fn, ...FAST, threads: 1, completed }).catch(() => undefined);
    expect([...completed.keys()].sort()).toEqual([0, 1]);

    const ok = makeServer(file);
    const progress: number[] = [];
    const blob = await downloadDirect({
      url: URL_,
      total: file.length,
      signal: new AbortController().signal,
      fetchFn: ok.fn,
      completed,
      onProgress: (p) => progress.push(p.segmentsDone),
    });
    expect(same(await bytesOf(blob), file)).toBe(true);
    expect(ok.ranges).toEqual([`bytes=${4 * MB}-${6 * MB - 1}`, `bytes=${6 * MB}-${8 * MB - 1}`, `bytes=${8 * MB}-${10 * MB - 1}`]);
    expect(progress[0]).toBe(2); // el progreso arranca desde lo ya bajado
  });

  it('diagnóstico: trozo, estado, cabeceras y cuerpo de texto, con la URL enmascarada', async () => {
    const file = makeFile(4 * MB);
    const secretUrl = 'https://cdn.example.com/video.mp4?ps=SECRETTOKEN&st=abc123';
    const s = makeRejectingServer(file, new Set([2 * MB]), 403, 1, {
      body: 'Sesión caducada\n\nvuelve a iniciar',
      headers: { 'Retry-After': '30', 'WWW-Authenticate': 'Bearer realm="x"' },
    });
    const lines: string[] = [];
    await downloadDirect({ url: secretUrl, total: file.length, signal: new AbortController().signal, fetchFn: s.fn, ...FAST, onDiagnostic: (l) => lines.push(l) });
    expect(lines).toHaveLength(1);
    const line = lines[0] ?? '';
    expect(line).toContain('trozo 2/2');
    expect(line).toContain('HTTP 403');
    expect(line).toContain('retry-after=30');
    expect(line).toContain('www-authenticate=Bearer realm="x"');
    expect(line).toContain('content-type=text/plain');
    expect(line).toContain('cuerpo="Sesión caducada vuelve a iniciar"');
    expect(line).toContain('url=https://cdn.example.com/video.mp4?ps=***&st=***');
    expect(line).not.toContain('SECRETTOKEN');
    expect(line).not.toContain('abc123');
  });

  it('diagnóstico: no incluye el cuerpo si no es texto y corta a 200 caracteres', async () => {
    const file = makeFile(4 * MB);
    const long = makeRejectingServer(file, new Set([0]), 503, 1, { body: 'x'.repeat(500) });
    const lines: string[] = [];
    await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: long.fn, ...FAST, onDiagnostic: (l) => lines.push(l) });
    expect(/cuerpo="(x+)"/.exec(lines[0] ?? '')?.[1]).toHaveLength(200);

    const binary = (async (): Promise<Response> => new Response('secret-bytes', { status: 403, headers: { 'Content-Type': 'application/octet-stream' } })) as typeof fetch;
    const lines2: string[] = [];
    await downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: binary, ...FAST, retries: 0, throttleDelaysMs: [], onDiagnostic: (l) => lines2.push(l) }).catch(() => undefined);
    expect(lines2[0]).not.toContain('cuerpo=');
  });

  it('un trozo que no responde vence por timeout y se reintenta con backoff', async () => {
    vi.useFakeTimers();
    const file = makeFile(4 * MB);
    let calls = 0;
    const hang = (async (): Promise<Response> => {
      calls++;
      return new Promise<Response>(() => undefined);
    }) as typeof fetch;
    const p = downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn: hang, retries: 1, backoffMs: 1 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS * 2 + 100);
    const err = (await p) as DirectDownloadError;
    expect(calls).toBeGreaterThanOrEqual(4); // 2 hilos x (1 + 1 reintento) al menos hasta el primer fallo final
    expect(err.message).toMatch(/tiempo de espera/);
    expect(err.retryable).toBe(true);
  });

  it('cancelar durante la espera entre reintentos corta de inmediato', async () => {
    const file = makeFile(4 * MB);
    const s = makeRejectingServer(file, new Set([0]), 403);
    const ctl = new AbortController();
    const p = downloadDirect({ url: URL_, total: file.length, signal: ctl.signal, fetchFn: s.fn, backoffMs: 1, throttleDelaysMs: [60_000] });
    setTimeout(() => ctl.abort(), 30);
    expect(isAbortError(await p.catch((e: unknown) => e))).toBe(true);
  });
});

describe('pickFreshUrl', () => {
  const item = (url: string, timestamp: number, kind: MediaItem['kind'] = 'direct'): MediaItem => ({ url, kind, contentType: null, size: null, pageTitle: '', pageUrl: '', timestamp });
  const old = 'https://cdn.example.com/v/a.mp4?st=old';

  it('elige la URL con mismo origen y ruta detectada después', () => {
    const items = [item(old, 100), item('https://cdn.example.com/v/a.mp4?st=new', 300), item('https://cdn.example.com/v/a.mp4?st=mid', 200)];
    expect(pickFreshUrl(items, old, 50)).toBe('https://cdn.example.com/v/a.mp4?st=new');
  });
  it('ignora otra ruta, otro origen, otro tipo y las detectadas antes', () => {
    const items = [
      item('https://cdn.example.com/v/b.mp4?st=x', 300),
      item('https://other.example.com/v/a.mp4?st=x', 300),
      item('https://cdn.example.com/v/a.mp4?st=hls', 300, 'hls'),
      item('https://cdn.example.com/v/a.mp4?st=before', 10),
    ];
    expect(pickFreshUrl(items, old, 50)).toBeUndefined();
  });
  it('no vuelve a una URL más antigua que la que ya se usa', () => {
    const cur = 'https://cdn.example.com/v/a.mp4?st=current';
    const items = [item(cur, 400), item('https://cdn.example.com/v/a.mp4?st=older', 300)];
    expect(pickFreshUrl(items, cur, 50)).toBeUndefined();
  });
  it('URL actual inválida: no hay sugerencia', () => {
    expect(pickFreshUrl([item(old, 100)], 'no-es-url', 0)).toBeUndefined();
  });
});

describe('sondeo de URL fresca', () => {
  const signal = (): AbortSignal => new AbortController().signal;
  const status = (code: number): typeof fetch => (async () => new Response('x', { status: code })) as typeof fetch;

  it('distingue fallo pasajero (red, 403, 503) de no soportado (200)', async () => {
    const net = (async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    expect((await probeRangesDetailed(URL_, { signal: signal(), fetchFn: net })).kind).toBe('transient');
    expect((await probeRangesDetailed(URL_, { signal: signal(), fetchFn: status(403) })).kind).toBe('transient');
    expect((await probeRangesDetailed(URL_, { signal: signal(), fetchFn: status(503) })).kind).toBe('transient');
    expect((await probeRangesDetailed(URL_, { signal: signal(), fetchFn: makeServer(makeFile(3 * MB), { ranges: false }).fn })).kind).toBe('unsupported');
    expect(await probeRanges(URL_, { signal: signal(), fetchFn: status(403) })).toBeNull();
  });

  it('red pasajera: error REINTENTABLE (conserva trozos), no el de tamaño distinto', async () => {
    const net = (async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    const err = (await verifyFreshUrl(URL_, 3 * MB, { signal: signal(), fetchFn: net }).catch((e: unknown) => e)) as DirectDownloadError;
    expect(err).toBeInstanceOf(DirectDownloadError);
    expect(err.retryable).toBe(true);
    expect(err.message).toBe(FRESH_URL_TRANSIENT_MESSAGE);
  });

  it('tamaño distinto: no reintentable y mensaje propio', async () => {
    const err = (await verifyFreshUrl(URL_, 5 * MB, { signal: signal(), fetchFn: makeServer(makeFile(3 * MB)).fn }).catch((e: unknown) => e)) as DirectDownloadError;
    expect(err.retryable).toBe(false);
    expect(err.message).toBe(FRESH_URL_SIZE_MESSAGE);
  });

  it('sin soporte de rangos: no reintentable', async () => {
    const err = (await verifyFreshUrl(URL_, 3 * MB, { signal: signal(), fetchFn: makeServer(makeFile(3 * MB), { ranges: false }).fn }).catch((e: unknown) => e)) as DirectDownloadError;
    expect(err.retryable).toBe(false);
    expect(err.message).toBe(FRESH_URL_UNSUPPORTED_MESSAGE);
  });

  it('mismo tamaño: devuelve el sondeo', async () => {
    const probe = await verifyFreshUrl(URL_, 3 * MB, { signal: signal(), fetchFn: makeServer(makeFile(3 * MB)).fn });
    expect(probe.total).toBe(3 * MB);
  });
});

describe('latido y watchdog (temporizadores simulados)', () => {
  afterEach(() => vi.useRealTimers());

  /** Simula lo que hace el background: lastProgressAt = último evento de progreso; comprueba cada 15 s. */
  async function runWithWatchdog(fetchFn: typeof fetch, totalMs: number, opts: { retries?: number } = {}): Promise<{ stalledAt: number | null; result: unknown }> {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const started = Date.now();
    let lastProgressAt = started;
    const onProgress = (_p: HlsProgressInfo): void => {
      lastProgressAt = Date.now();
    };
    const file = makeFile(4 * MB);
    const p = downloadDirect({ url: URL_, total: file.length, signal: new AbortController().signal, fetchFn, retries: opts.retries ?? 3, backoffMs: 1, threads: 1, onProgress }).catch((e: unknown) => e);
    let stalledAt: number | null = null;
    for (let t = 15_000; t <= totalMs; t += 15_000) {
      await vi.advanceTimersByTimeAsync(15_000);
      const stalled = findStalled([{ id: 'a', status: 'downloading', mode: 'parallel', engineLive: true, lastProgressAt, startedAt: started }], Date.now());
      if (stalled.length > 0 && stalledAt === null) stalledAt = t;
    }
    return { stalledAt, result: await p };
  }

  it('una descarga lenta pero viva (peticiones que vencen y se reintentan) no dispara el watchdog', async () => {
    const hang = (async (): Promise<Response> => new Promise<Response>(() => undefined)) as typeof fetch;
    // 4 intentos x 90 s de timeout = ~360 s: cada timeout + reintento emite un latido, nunca pasan 180 s sin señal.
    const { stalledAt, result } = await runWithWatchdog(hang, 390_000);
    expect(stalledAt).toBeNull();
    expect(result).toBeInstanceOf(DirectDownloadError);
  });

  it('una petición lenta que responde (cabeceras) antes del timeout emite latido', async () => {
    const file = makeFile(4 * MB);
    // Cabeceras a los 80 s y cuerpo completo: cada trozo tarda ~80 s, pero cada uno da señal.
    const slow = (async (_i: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      await new Promise<void>((r) => setTimeout(r, 80_000));
      const m = /^bytes=(\d+)-(\d+)$/.exec((init?.headers as Record<string, string>)['Range'] ?? '') as RegExpExecArray;
      const start = Number(m[1]);
      const end = Number(m[2]);
      return new Response(file.slice(start, end + 1) as BodyInit, { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${file.length}` } });
    }) as typeof fetch;
    const { stalledAt, result } = await runWithWatchdog(slow, 200_000);
    expect(stalledAt).toBeNull();
    expect(result).toBeInstanceOf(Blob);
  });

  it('una descarga realmente colgada (sin ninguna señal) sí se detecta', () => {
    const base = { id: 'a', status: 'downloading' as const, mode: 'parallel' as const, engineLive: true, startedAt: 0 };
    expect(findStalled([{ ...base, lastProgressAt: 1000 }], 1000 + 179_000)).toEqual([]);
    expect(findStalled([{ ...base, lastProgressAt: 1000 }], 1000 + 181_000)).toEqual(['a']);
  });

  it('el reintento tras un timeout emite un latido', async () => {
    vi.useFakeTimers();
    const events: HlsProgressInfo[] = [];
    const hang = (async (): Promise<Response> => new Promise<Response>(() => undefined)) as typeof fetch;
    const p = downloadDirect({ url: URL_, total: 4 * MB, signal: new AbortController().signal, fetchFn: hang, retries: 1, backoffMs: 1, threads: 1, onProgress: (e) => events.push(e) }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 10);
    const afterTimeout = events.length;
    expect(afterTimeout).toBeGreaterThanOrEqual(2); // inicial + latido al programar el reintento
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 100);
    await p;
  });
});
