import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetForTests, closeOffscreenIfIdle, createDownload, ensureOffscreen, getDownload, listDownloads, sendToEngine, updateDownload } from './downloads';
import type { DownloadState } from './types';

function download(id: string, extra: Partial<DownloadState> = {}): DownloadState {
  return {
    id,
    kind: 'direct',
    mediaId: 'https://example.com/a.mp4',
    sourceUrl: 'https://example.com/a.mp4',
    title: 'a.mp4',
    quality: '',
    separateAudio: false,
    status: 'queued',
    queuedAt: 1,
    segmentsDone: 0,
    segmentsTotal: 0,
    bytes: 0,
    speed: 0,
    startedAt: 1,
    ...extra,
  };
}

/** chrome.storage.session simulado con lectura diferida para forzar la carrera de la carga en frío. */
function stubChrome(initial: Record<string, unknown>) {
  const data: Record<string, unknown> = { ...initial };
  const get = vi.fn(async (k: string) => {
    await new Promise((r) => setTimeout(r, 5));
    return k in data ? { [k]: structuredClone(data[k]) } : {};
  });
  const set = vi.fn(async (o: Record<string, unknown>) => {
    Object.assign(data, structuredClone(o));
  });
  vi.stubGlobal('chrome', {
    storage: { session: { get, set } },
    runtime: { sendMessage: vi.fn(async () => undefined) },
  });
  return { get, set, data };
}

describe('downloads: carga en frío', () => {
  beforeEach(() => __resetForTests());
  afterEach(() => vi.unstubAllGlobals());

  it('N llamadas concurrentes hacen una sola lectura y ven el mismo estado', async () => {
    const { get } = stubChrome({ downloads: { a: download('a') } });
    const results = await Promise.all([getDownload('a'), getDownload('a'), listDownloads(), getDownload('a')]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(results[0]).toBe(results[1]);
    expect(results[0]).toBe(results[3]);
    expect(results[2]).toHaveLength(1);
  });

  it('un parche y una lectura concurrentes no pierden el parche', async () => {
    const { get, data } = stubChrome({ downloads: { a: download('a') } });
    await Promise.all([updateDownload('a', { bytes: 5 }), listDownloads(), updateDownload('a', { speed: 9 })]);
    expect(get).toHaveBeenCalledTimes(1);
    const cur = await getDownload('a');
    expect(cur?.bytes).toBe(5);
    expect(cur?.speed).toBe(9);
    const stored = data.downloads as Record<string, DownloadState>;
    expect(stored.a?.bytes).toBe(5);
    expect(stored.a?.speed).toBe(9);
  });

  it('crear y leer a la vez conserva lo creado', async () => {
    stubChrome({});
    await Promise.all([createDownload(download('x')), createDownload(download('y')), listDownloads()]);
    expect((await listDownloads()).map((d) => d.id).sort()).toEqual(['x', 'y']);
  });

  it('un fallo de lectura no queda cacheado: el siguiente intento vuelve a leer', async () => {
    const { get } = stubChrome({ downloads: { a: download('a') } });
    get.mockRejectedValueOnce(new Error('boom'));
    await expect(listDownloads()).rejects.toThrow('boom');
    expect(await listDownloads()).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('un fallo síncrono de get() tampoco queda cacheado', async () => {
    const { get } = stubChrome({ downloads: { a: download('a') } });
    get.mockImplementationOnce(() => {
      throw new Error('sync');
    });
    await expect(listDownloads()).rejects.toThrow('sync');
    expect(await listDownloads()).toHaveLength(1);
  });
});

describe('downloads: ciclo de vida del offscreen', () => {
  beforeEach(() => __resetForTests());
  afterEach(() => vi.unstubAllGlobals());

  function stubOffscreen(initial: Record<string, unknown>, opts: { hasDocument?: () => Promise<boolean>; sendMessage?: (m: unknown) => Promise<unknown> } = {}) {
    const stub = stubChrome(initial);
    let exists = false;
    const events: string[] = [];
    const offscreen = {
      hasDocument: vi.fn(opts.hasDocument ?? (async () => exists)),
      createDocument: vi.fn(async () => {
        events.push('create:start');
        await new Promise((r) => setTimeout(r, 10));
        exists = true;
        events.push('create:end');
      }),
      closeDocument: vi.fn(async () => {
        events.push('close');
        exists = false;
      }),
    };
    vi.stubGlobal('chrome', {
      storage: { session: { get: stub.get, set: stub.set } },
      runtime: { sendMessage: vi.fn(opts.sendMessage ?? (async () => ({ ok: true }))) },
      offscreen,
    });
    return { offscreen, events, setExists: (v: boolean) => (exists = v) };
  }

  it('dos ensureOffscreen simultáneos crean un solo documento', async () => {
    const { offscreen } = stubOffscreen({});
    await Promise.all([ensureOffscreen(), ensureOffscreen()]);
    expect(offscreen.createDocument).toHaveBeenCalledTimes(1);
  });

  it('no cierra si nada vivo: cierra', async () => {
    const { offscreen, setExists } = stubOffscreen({ downloads: { a: download('a', { status: 'completed' }) } });
    setExists(true);
    await closeOffscreenIfIdle();
    expect(offscreen.closeDocument).toHaveBeenCalledTimes(1);
  });

  it('no cierra si hay un motor vivo', async () => {
    const { offscreen, setExists } = stubOffscreen({ downloads: { a: download('a', { status: 'downloading', engineLive: true }) } });
    setExists(true);
    await closeOffscreenIfIdle();
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
  });

  it('un launch que marca engineLive mientras se comprueba el documento evita el cierre', async () => {
    let started = false;
    const { offscreen } = stubOffscreen(
      { downloads: { a: download('a') } },
      {
        hasDocument: async () => {
          // A mitad de la comprobación arranca una descarga en el documento existente.
          if (!started) {
            started = true;
            await updateDownload('a', { status: 'downloading', engineLive: true });
          }
          return true;
        },
      },
    );
    await closeOffscreenIfIdle();
    expect(offscreen.closeDocument).not.toHaveBeenCalled();
  });

  it('cierre y creación casi simultáneos se serializan: el cierre no pisa la creación', async () => {
    const { offscreen, events } = stubOffscreen({ downloads: { a: download('a', { status: 'completed' }) } });
    await Promise.all([ensureOffscreen(), closeOffscreenIfIdle()]);
    expect(offscreen.createDocument).toHaveBeenCalledTimes(1);
    // El cierre espera a que termine la creación (no se solapan).
    expect(events).toEqual(['create:start', 'create:end', 'close']);
  });

  it('sendToEngine asegura el documento y traduce la respuesta', async () => {
    const { offscreen } = stubOffscreen({}, { sendMessage: async () => ({ ok: false, error: 'unknown' }) });
    const res = await sendToEngine({ target: 'offscreen', type: 'resume', id: 'a' });
    expect(offscreen.createDocument).toHaveBeenCalledTimes(1);
    expect(res.outcome).toBe('unknown');
  });
});
