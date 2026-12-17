import { urlsMatch } from './hls';
import { visibleCount } from './hls-visibility';
import { clearDrafts } from './name-drafts';
import { sameTitle } from './player-title';
import type { MediaItem, PageTitleInfo } from './types';

interface TabState {
  items: MediaItem[];
  blobDetected: boolean;
  /** Título detectado por el content script (episodio del player). */
  pageTitle?: PageTitleInfo;
}

const cache = new Map<number, TabState>();
const key = (tabId: number): string => `tab:${tabId}`;

/** Lecturas en curso por pestaña: las llamadas concurrentes con la caché fría comparten una sola lectura. */
const pending = new Map<number, Promise<TabState>>();

function load(tabId: number): Promise<TabState> {
  const cached = cache.get(tabId);
  if (cached) return Promise.resolve(cached);
  const inFlight = pending.get(tabId);
  if (inFlight) return inFlight;
  let p!: Promise<TabState>;
  p = (async () => {
    try {
      await Promise.resolve(); // garantiza que `p` ya está asignada aunque get() lance de forma síncrona
      const stored = await chrome.storage.session.get(key(tabId));
      // clearTab durante la lectura: lo leído ya no vale, no se cachea.
      if (pending.get(tabId) !== p) return { items: [], blobDetected: false };
      const state = (stored[key(tabId)] as TabState | undefined) ?? { items: [], blobDetected: false };
      cache.set(tabId, state);
      return state;
    } finally {
      if (pending.get(tabId) === p) pending.delete(tabId); // un fallo no queda cacheado
    }
  })();
  pending.set(tabId, p);
  return p;
}

/** Solo para tests: descarta cachés y lecturas pendientes del módulo. */
export function __resetForTests(): void {
  cache.clear();
  pending.clear();
}

async function save(tabId: number, state: TabState): Promise<void> {
  cache.set(tabId, state);
  await chrome.storage.session.set({ [key(tabId)]: state });
  const count = visibleCount(state.items);
  await chrome.action.setBadgeText({ tabId, text: count > 0 ? String(count) : '' });
}

export async function addMedia(tabId: number, item: MediaItem): Promise<void> {
  const state = await load(tabId);
  const existing = state.items.find((i) => i.url === item.url);
  if (existing) {
    // Completa datos faltantes sin duplicar
    existing.size ??= item.size;
    existing.contentType ??= item.contentType;
    await save(tabId, state);
    return;
  }
  state.items.push(item);
  await save(tabId, state);
}

/**
 * Agrega un HLS ya analizado. Un master oculta sus playlists hijas (variantes/rendiciones)
 * y un media playlist que pertenece a un master conocido se agrega oculto.
 */
export async function addHlsItem(tabId: number, item: MediaItem): Promise<void> {
  const state = await load(tabId);
  const existing = state.items.find((i) => i.url === item.url);
  if (existing) {
    existing.hls = item.hls;
    existing.size = null;
  } else {
    state.items.push(item);
  }
  const current = existing ?? item;
  if (current.hls?.role === 'master') {
    const children = current.hls.childUrls;
    for (const other of state.items) {
      if (other !== current && children.some((c) => urlsMatch(c, other.url))) other.hidden = true;
    }
  } else {
    const belongs = state.items.some(
      (m) => m !== current && m.hls?.role === 'master' && m.hls.childUrls.some((c) => urlsMatch(c, current.url)),
    );
    if (belongs) current.hidden = true;
  }
  await save(tabId, state);
}

export async function setBlobDetected(tabId: number): Promise<void> {
  const state = await load(tabId);
  if (state.blobDetected) return;
  state.blobDetected = true;
  await save(tabId, state);
}

/** Guarda el título detectado; devuelve true si cambió. */
export async function setPageTitle(tabId: number, info: PageTitleInfo): Promise<boolean> {
  const state = await load(tabId);
  if (sameTitle(state.pageTitle, info)) return false;
  state.pageTitle = info;
  await save(tabId, state);
  return true;
}

export async function getTabState(tabId: number): Promise<TabState> {
  return load(tabId);
}

export async function clearTab(tabId: number): Promise<void> {
  cache.delete(tabId);
  pending.delete(tabId);
  await chrome.storage.session.remove(key(tabId));
  await clearDrafts(tabId).catch(() => undefined);
  await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => undefined);
}
