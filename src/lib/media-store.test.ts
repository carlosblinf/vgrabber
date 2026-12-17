import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetForTests, addMedia, clearTab, getTabState } from './media-store';
import type { MediaItem } from './types';

function media(url: string): MediaItem {
  return { url, kind: 'direct', contentType: 'video/mp4', size: null, pageTitle: 't', pageUrl: 'https://example.com/', timestamp: 1 };
}

function stubChrome(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  const get = vi.fn(async (k: string) => {
    await new Promise((r) => setTimeout(r, 5));
    return k in data ? { [k]: structuredClone(data[k]) } : {};
  });
  const set = vi.fn(async (o: Record<string, unknown>) => {
    Object.assign(data, structuredClone(o));
  });
  const remove = vi.fn(async (k: string) => {
    delete data[k];
  });
  vi.stubGlobal('chrome', {
    storage: { session: { get, set, remove } },
    action: { setBadgeText: vi.fn(async () => undefined) },
  });
  return { get, set, remove, data };
}

describe('media-store: carga en frío por pestaña', () => {
  beforeEach(() => __resetForTests());
  afterEach(() => vi.unstubAllGlobals());

  it('dos addMedia concurrentes en frío conservan ambos medios', async () => {
    const { get, data } = stubChrome();
    await Promise.all([addMedia(1, media('https://example.com/a.mp4')), addMedia(1, media('https://example.com/b.mp4'))]);
    expect(get).toHaveBeenCalledTimes(1);
    expect((await getTabState(1)).items.map((i) => i.url).sort()).toEqual(['https://example.com/a.mp4', 'https://example.com/b.mp4']);
    expect((data['tab:1'] as { items: unknown[] }).items).toHaveLength(2);
  });

  it('una sola lectura para N llamadas concurrentes, el mismo objeto', async () => {
    const { get } = stubChrome();
    const states = await Promise.all([getTabState(1), getTabState(1), getTabState(1)]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(states[0]).toBe(states[1]);
    expect(states[0]).toBe(states[2]);
  });

  it('las pestañas son independientes', async () => {
    const { get } = stubChrome();
    await Promise.all([addMedia(1, media('https://example.com/a.mp4')), addMedia(2, media('https://example.com/b.mp4'))]);
    expect(get).toHaveBeenCalledTimes(2);
    expect((await getTabState(1)).items).toHaveLength(1);
    expect((await getTabState(2)).items).toHaveLength(1);
  });

  it('un fallo de lectura no queda cacheado', async () => {
    const { get } = stubChrome();
    get.mockRejectedValueOnce(new Error('boom'));
    await expect(getTabState(1)).rejects.toThrow('boom');
    await addMedia(1, media('https://example.com/a.mp4'));
    expect((await getTabState(1)).items).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('clearTab limpia la caché y descarta una lectura pendiente', async () => {
    const { get } = stubChrome({ 'tab:1': { items: [media('https://example.com/old.mp4')], blobDetected: false } });
    const stale = getTabState(1); // lectura en vuelo
    await clearTab(1);
    await stale;
    // Lo leído antes del clear no se cachea: la siguiente lectura va a storage y ve el estado limpio.
    expect((await getTabState(1)).items).toHaveLength(0);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
