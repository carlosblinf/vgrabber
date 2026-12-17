import { afterEach, describe, expect, it, vi } from 'vitest';
import { PauseGate, REQUEST_TIMEOUT_MS } from './engine-utils';
import { downloadHls, isAbortError } from './hls-download';
import type { HlsProgressInfo } from './types';

const BASE = 'https://cdn.example.com/v/';

const FMP4_PLAYLIST = `#EXTM3U
#EXT-X-TARGETDURATION:4
#EXT-X-MAP:URI="init.mp4"
#EXTINF:4,
s0.m4s
#EXTINF:4,
s1.m4s
#EXTINF:4,
s2.m4s
#EXTINF:4,
s3.m4s
#EXT-X-ENDLIST`;

const TS_PLAYLIST = `#EXTM3U
#EXTINF:4,
a.ts
#EXTINF:4,
b.ts
#EXT-X-ENDLIST`;

function makeFetch(files: Record<string, Uint8Array | string>, opts: { delayMs?: number; failFirst?: Set<string> } = {}) {
  const calls: string[] = [];
  const failed = new Set<string>();
  const fn = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    const signal = init?.signal;
    if (opts.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, opts.delayMs);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });
    }
    if (opts.failFirst?.has(url) && !failed.has(url)) {
      failed.add(url);
      return new Response('x', { status: 500 });
    }
    const body = files[url];
    if (body === undefined) return new Response('nf', { status: 404 });
    return new Response(body as BodyInit, { status: 200 });
  }) as typeof fetch;
  return { fn, calls };
}

const bytes = (...n: number[]): Uint8Array => new Uint8Array(n);
async function read(blob: Blob): Promise<number[]> {
  return Array.from(new Uint8Array(await blob.arrayBuffer()));
}

describe('downloadHls', () => {
  it('ensambla fMP4 en orden init + segmentos aunque lleguen desordenados', async () => {
    const files: Record<string, Uint8Array | string> = {
      [`${BASE}p.m3u8`]: FMP4_PLAYLIST,
      [`${BASE}init.mp4`]: bytes(1),
      [`${BASE}s0.m4s`]: bytes(10, 10),
      [`${BASE}s1.m4s`]: bytes(11),
      [`${BASE}s2.m4s`]: bytes(12, 12, 12),
      [`${BASE}s3.m4s`]: bytes(13),
    };
    const { fn } = makeFetch(files);
    const progress: HlsProgressInfo[] = [];
    const res = await downloadHls({
      variantUrl: `${BASE}p.m3u8`,
      signal: new AbortController().signal,
      fetchFn: fn,
      concurrency: 3,
      backoffMs: 0,
      onProgress: (p) => progress.push(p),
    });
    expect(res.ext).toBe('mp4');
    expect(await read(res.blob)).toEqual([1, 10, 10, 11, 12, 12, 12, 13]);
    const last = progress.at(-1);
    expect(last?.phase).toBe('assembling');
    expect(progress.filter((p) => p.phase === 'downloading').at(-1)?.segmentsDone).toBe(4);
    expect(last?.segmentsTotal).toBe(4);
  });

  it('pausa sin lanzar segmentos nuevos y reanuda sin repetir', async () => {
    const files: Record<string, Uint8Array | string> = {
      [`${BASE}p.m3u8`]: FMP4_PLAYLIST,
      [`${BASE}init.mp4`]: bytes(1),
      [`${BASE}s0.m4s`]: bytes(10),
      [`${BASE}s1.m4s`]: bytes(11),
      [`${BASE}s2.m4s`]: bytes(12),
      [`${BASE}s3.m4s`]: bytes(13),
    };
    const { fn, calls } = makeFetch(files, { delayMs: 30 });
    const gate = new PauseGate();
    const p = downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, concurrency: 1, backoffMs: 0, gate });
    await new Promise((r) => setTimeout(r, 100)); // playlist + init + ~1 segmento
    gate.pause();
    await new Promise((r) => setTimeout(r, 120));
    const whilePaused = calls.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.length).toBe(whilePaused);
    gate.resume();
    const res = await p;
    expect(await read(res.blob)).toEqual([1, 10, 11, 12, 13]);
    expect(new Set(calls).size).toBe(calls.length); // nada repetido
  });

  it('reintenta ante errores HTTP', async () => {
    const url = `${BASE}s0.m4s`;
    const files: Record<string, Uint8Array | string> = {
      [`${BASE}p.m3u8`]: '#EXTM3U\n#EXTINF:4,\ns0.m4s\n#EXT-X-ENDLIST',
      [url]: bytes(7),
    };
    const { fn, calls } = makeFetch(files, { failFirst: new Set([url]) });
    const res = await downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, backoffMs: 0 });
    expect(await read(res.blob)).toEqual([7]);
    expect(calls.filter((c) => c === url)).toHaveLength(2);
  });

  it('falla con mensaje claro si se agotan los reintentos', async () => {
    const { fn } = makeFetch({ [`${BASE}p.m3u8`]: '#EXTM3U\n#EXTINF:4,\nmissing.ts\n#EXT-X-ENDLIST' });
    await expect(
      downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, backoffMs: 0, retries: 1 }),
    ).rejects.toThrow(/No se pudo descargar/);
  });

  it('se cancela con AbortController', async () => {
    const files: Record<string, Uint8Array | string> = { [`${BASE}p.m3u8`]: FMP4_PLAYLIST, [`${BASE}init.mp4`]: bytes(1) };
    for (let i = 0; i < 4; i++) files[`${BASE}s${i}.m4s`] = bytes(i);
    const { fn, calls } = makeFetch(files, { delayMs: 30 });
    const ctrl = new AbortController();
    const p = downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: ctrl.signal, fetchFn: fn, concurrency: 2, backoffMs: 0 });
    setTimeout(() => ctrl.abort(), 80);
    const err = await p.catch((e: unknown) => e);
    expect(isAbortError(err)).toBe(true);
    expect(calls.some((c) => c.endsWith('s3.m4s'))).toBe(false);
  });

  it('TS: usa el transmux; si falla guarda .ts con aviso', async () => {
    const files: Record<string, Uint8Array | string> = {
      [`${BASE}p.m3u8`]: TS_PLAYLIST,
      [`${BASE}a.ts`]: bytes(1, 2),
      [`${BASE}b.ts`]: bytes(3),
    };
    const ok = await downloadHls({
      variantUrl: `${BASE}p.m3u8`,
      signal: new AbortController().signal,
      fetchFn: makeFetch(files).fn,
      transmux: (segs) => [bytes(99), ...segs],
    });
    expect(ok.ext).toBe('mp4');
    expect(await read(ok.blob)).toEqual([99, 1, 2, 3]);

    const bad = await downloadHls({
      variantUrl: `${BASE}p.m3u8`,
      signal: new AbortController().signal,
      fetchFn: makeFetch(files).fn,
      transmux: () => {
        throw new Error('boom');
      },
    });
    expect(bad.ext).toBe('ts');
    expect(bad.warning).toContain('.ts');
    expect(await read(bad.blob)).toEqual([1, 2, 3]);
  });

  it('descifra AES-128 con IV explícito', async () => {
    const keyBytes = new Uint8Array(16).map((_, i) => i + 1);
    const iv = new Uint8Array(16).fill(5);
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-CBC', false, ['encrypt']);
    const plain = bytes(1, 2, 3, 4, 5);
    const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, plain as BufferSource));
    const ivHex = Array.from(iv, (b) => b.toString(16).padStart(2, '0')).join('');
    const files: Record<string, Uint8Array | string> = {
      [`${BASE}p.m3u8`]: `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=0x${ivHex}\n#EXTINF:4,\ns0.m4s\n#EXT-X-ENDLIST`,
      [`${BASE}k.bin`]: keyBytes,
      [`${BASE}s0.m4s`]: enc,
    };
    const res = await downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: new AbortController().signal, fetchFn: makeFetch(files).fn });
    expect(await read(res.blob)).toEqual([1, 2, 3, 4, 5]);
  });

  describe('timeout por petición', () => {
    afterEach(() => vi.useRealTimers());

    it('un segmento que nunca responde cuenta como fallo y se agotan los reintentos', async () => {
      vi.useFakeTimers();
      const fn = (async (input: RequestInfo | URL): Promise<Response> => {
        if (String(input).endsWith('.m3u8')) return new Response('#EXTM3U\n#EXTINF:4,\ns0.m4s\n#EXT-X-ENDLIST', { status: 200 });
        return new Promise<Response>(() => undefined); // abre y calla
      }) as typeof fetch;
      const p = downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, retries: 1, backoffMs: 1 });
      const result = p.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS * 2 + 100);
      const err = await result;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/No se pudo descargar.*tiempo de espera/);
    });

    it('la cancelación sigue funcionando mientras se espera la respuesta', async () => {
      vi.useFakeTimers();
      const fn = (async (): Promise<Response> => new Promise<Response>(() => undefined)) as typeof fetch;
      const ctl = new AbortController();
      const result = downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: ctl.signal, fetchFn: fn }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(1000);
      ctl.abort();
      expect(isAbortError(await result)).toBe(true);
    });
  });
});

describe('downloadHls: privacidad y latido', () => {
  it('el error de un segmento no incluye el token de la URL', async () => {
    const base = 'https://cdn.example.com/v/';
    const files: Record<string, Uint8Array | string> = {
      [`${base}p.m3u8`]: `#EXTM3U\n#EXTINF:4,\ns0.ts?token=SECRET\n#EXT-X-ENDLIST`,
    };
    const { fn } = makeFetch(files); // el segmento no existe -> 404 en todos los intentos
    const err = (await downloadHls({ variantUrl: `${base}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, retries: 1, backoffMs: 0 }).catch((e: unknown) => e)) as Error;
    expect(err.message).toContain('https://cdn.example.com/v/s0.ts');
    expect(err.message).not.toContain('SECRET');
    expect(err.message).toContain('token=***');
  });

  it('un segmento con ruta tipo token tampoco se filtra', async () => {
    const base = 'https://cdn.example.com/';
    const tok = 'aB3dE6gH9jK2mN5pQ8sT1vW4xYz';
    const files: Record<string, Uint8Array | string> = {
      [`${base}p.m3u8`]: `#EXTM3U\n#EXTINF:4,\n${tok}/s0.ts\n#EXT-X-ENDLIST`,
    };
    const { fn } = makeFetch(files);
    const err = (await downloadHls({ variantUrl: `${base}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, retries: 0, backoffMs: 0 }).catch((e: unknown) => e)) as Error;
    expect(err.message).not.toContain(tok);
  });

  it('emite un latido al programar un reintento', async () => {
    const files: Record<string, Uint8Array | string> = {
      [`${BASE}p.m3u8`]: `#EXTM3U\n#EXTINF:4,\ns0.ts\n#EXT-X-ENDLIST`,
      [`${BASE}s0.ts`]: bytes(1),
    };
    const { fn } = makeFetch(files, { failFirst: new Set([`${BASE}s0.ts`]) });
    const events: HlsProgressInfo[] = [];
    await downloadHls({ variantUrl: `${BASE}p.m3u8`, signal: new AbortController().signal, fetchFn: fn, retries: 2, backoffMs: 0, transmux: (s) => s, onProgress: (e) => events.push(e) });
    // inicial + latido por el fallo + latidos de respuesta + fin de segmento + ensamblado
    expect(events.filter((e) => e.phase === 'downloading').length).toBeGreaterThanOrEqual(4);
  });
});
