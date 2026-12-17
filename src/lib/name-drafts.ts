/**
 * Borradores del nombre de archivo que el usuario escribe en el popup. Viven en chrome.storage.session,
 * por pestaña y indexados por id de medio, para sobrevivir a cerrar el popup.
 */
export type NameDrafts = Record<string, string>;

export const draftsKey = (tabId: number): string => `nameDrafts:${tabId}`;

/** Conserva solo los borradores de medios que siguen detectados. */
export function pruneDrafts(drafts: NameDrafts, liveIds: Iterable<string>): NameDrafts {
  const live = new Set(liveIds);
  return Object.fromEntries(Object.entries(drafts).filter(([id]) => live.has(id)));
}

export async function loadDrafts(tabId: number): Promise<NameDrafts> {
  const stored = await chrome.storage.session.get(draftsKey(tabId));
  const raw: unknown = stored[draftsKey(tabId)];
  if (typeof raw !== 'object' || raw === null) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

export async function saveDrafts(tabId: number, drafts: NameDrafts): Promise<void> {
  if (Object.keys(drafts).length === 0) await chrome.storage.session.remove(draftsKey(tabId));
  else await chrome.storage.session.set({ [draftsKey(tabId)]: drafts });
}

export async function clearDrafts(tabId: number): Promise<void> {
  await chrome.storage.session.remove(draftsKey(tabId));
}
