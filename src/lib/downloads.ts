/**
 * Estado de las descargas (chrome.storage.session) y utilidades del offscreen document.
 * Vive en el background; el offscreen solo descarga y reporta.
 */
import { parseEngineResponse, type EngineOutcome } from './offscreen-protocol';
import type { BroadcastMessage, DownloadState, OffscreenMessage } from './types';

const STORAGE_KEY = 'downloads';
const OFFSCREEN_PATH = 'offscreen.html';

let cache: Record<string, DownloadState> | null = null;
/** Lectura en curso: las llamadas concurrentes con la caché fría comparten una sola lectura y el mismo objeto. */
let loading: Promise<Record<string, DownloadState>> | null = null;

function load(): Promise<Record<string, DownloadState>> {
  if (cache) return Promise.resolve(cache);
  loading ??= (async () => {
    try {
      await Promise.resolve(); // el finally nunca corre antes de asignar `loading`, aunque get() lance de forma síncrona
      const stored = await chrome.storage.session.get(STORAGE_KEY);
      cache ??= (stored[STORAGE_KEY] as Record<string, DownloadState> | undefined) ?? {};
      return cache;
    } finally {
      loading = null; // si la lectura falla no se cachea el fallo: el siguiente intento vuelve a leer
    }
  })();
  return loading;
}

/** Solo para tests: descarta la caché y la lectura pendiente del módulo. */
export function __resetForTests(): void {
  cache = null;
  loading = null;
}

async function persist(): Promise<void> {
  if (cache) await chrome.storage.session.set({ [STORAGE_KEY]: cache });
}

export async function listDownloads(): Promise<DownloadState[]> {
  const all = await load();
  return Object.values(all).sort((a, b) => b.startedAt - a.startedAt);
}

export async function getDownload(id: string): Promise<DownloadState | undefined> {
  return (await load())[id];
}

export async function findByChromeDownloadId(chromeId: number): Promise<DownloadState | undefined> {
  return Object.values(await load()).find((d) => d.chromeDownloadId === chromeId);
}

function broadcast(download: DownloadState): void {
  const msg: BroadcastMessage = { type: 'downloadUpdate', download };
  chrome.runtime.sendMessage(msg).catch(() => undefined); // sin popup abierto no hay receptor
}

export async function createDownload(state: DownloadState): Promise<void> {
  const all = await load();
  all[state.id] = state;
  await persist();
  broadcast(state);
}

export async function updateDownload(id: string, patch: Partial<DownloadState>): Promise<DownloadState | undefined> {
  const all = await load();
  const current = all[id];
  if (!current) return undefined;
  const next = { ...current, ...patch };
  all[id] = next;
  await persist();
  broadcast(next);
  return next;
}

/** Elimina descargas del estado y avisa al popup. */
export async function removeDownloads(ids: string[]): Promise<void> {
  const all = await load();
  const removed = ids.filter((id) => id in all);
  for (const id of removed) delete all[id];
  if (removed.length === 0) return;
  await persist();
  const msg: BroadcastMessage = { type: 'downloadsRemoved', ids: removed };
  chrome.runtime.sendMessage(msg).catch(() => undefined);
}

/**
 * Crear y cerrar el offscreen pasan por la misma cadena: nunca se cierra mientras otro lo crea, y
 * quien cierra re-comprueba "nada vivo" dentro del bloqueo, justo antes de cerrar.
 */
let offscreenChain: Promise<unknown> = Promise.resolve();

function withOffscreenLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = offscreenChain.then(fn, fn);
  offscreenChain = run.catch(() => undefined);
  return run;
}

/** Crea el offscreen document si no existe. */
export function ensureOffscreen(): Promise<void> {
  return withOffscreenLock(async () => {
    if (await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['BLOBS'],
      justification: 'Ensamblar segmentos de video en un Blob y generar la URL de descarga.',
    });
  });
}

/** Envía un mensaje al offscreen reintentando mientras termina de cargar. */
export async function sendToOffscreen(msg: OffscreenMessage): Promise<unknown> {
  let lastError: unknown;
  for (let i = 0; i < 20; i++) {
    try {
      const res: unknown = await chrome.runtime.sendMessage(msg);
      if (res) return res;
    } catch (e) {
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw lastError instanceof Error ? lastError : new Error('El motor de descarga no respondió');
}

/** Ids de las descargas que el motor del offscreen conserva en memoria (vacío si no hay documento). */
export async function listOffscreenIds(): Promise<string[]> {
  if (!(await chrome.offscreen.hasDocument())) return [];
  try {
    const res = await sendToOffscreen({ target: 'offscreen', type: 'listActive' });
    const ids = (res as { ids?: unknown } | null)?.ids;
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Cierra el offscreen document si ningún motor conserva descargas ni hay URLs pendientes de revocar. */
export function closeOffscreenIfIdle(): Promise<void> {
  return withOffscreenLock(async () => {
    const busy = async (): Promise<boolean> => Object.values(await load()).some((d) => d.engineLive || d.objectUrl);
    if (await busy()) return;
    if (!(await chrome.offscreen.hasDocument())) return;
    // Un launch() pudo marcar engineLive mientras se comprobaba el documento: se re-comprueba antes de cerrar.
    if (await busy()) return;
    await chrome.offscreen.closeDocument().catch(() => undefined);
  });
}

/**
 * Envía un mensaje a un motor: antes asegura que exista el offscreen. Si el documento acaba de crearse,
 * el motor no tiene la descarga y la respuesta será `unknown` (motor perdido).
 */
export async function sendToEngine(msg: OffscreenMessage): Promise<{ outcome: EngineOutcome; resumed: boolean }> {
  await ensureOffscreen();
  return parseEngineResponse(await sendToOffscreen(msg));
}
