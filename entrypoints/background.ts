import { classifyMedia, isHttpUrl, isTinyDirectMedia } from '@/src/lib/classify';
import {
  DASH_UNSUPPORTED_ERROR,
  HlsError,
  errorInfo,
  masterToInfo,
  mediaToInfo,
  parseMediaPlaylist,
  parsePlaylist,
} from '@/src/lib/hls';
import { composeFilename, defaultHlsBase, directExtension, sanitizeBaseName } from '@/src/lib/filename';
import { decideEngineEvent, decideRetry, shouldIgnoreEngineEvent } from '@/src/lib/engine-events';
import { isFailedHls, isVisibleMedia, maskUrl, recordHlsFailure, shouldRetryHls, type HlsFailure } from '@/src/lib/hls-visibility';
import {
  closeOffscreenIfIdle,
  createDownload,
  ensureOffscreen,
  findByChromeDownloadId,
  getDownload,
  listDownloads,
  listOffscreenIds,
  removeDownloads,
  sendToEngine,
  sendToOffscreen,
  updateDownload,
} from '@/src/lib/downloads';
import { pickFreshUrl } from '@/src/lib/direct-download';
import { ENGINE_LOST_MESSAGE } from '@/src/lib/offscreen-protocol';
import { STALLED_MESSAGE, STALL_THRESHOLD_MS, WATCHDOG_INTERVAL_MS, findStalled, splitStalled } from '@/src/lib/watchdog';
import { SpeedMeter } from '@/src/lib/engine-utils';
import { holdsSlot, isCancellable, isFinished, selectToStart } from '@/src/lib/queue';
import { addHlsItem, addMedia, clearTab, getTabState, setBlobDetected, setPageTitle } from '@/src/lib/media-store';
import { isTitleSource } from '@/src/lib/player-title';
import { RESTRICTED_SITE_ERROR, shouldIgnoreMedia } from '@/src/lib/restricted-sites';
import type {
  BroadcastMessage,
  ContentMessage,
  DownloadState,
  GetDownloadsResponse,
  GetMediaResponse,
  HlsInfo,
  MediaItem,
  Message,
  PageTitleInfo,
  SimpleResponse,
  StartDownloadResponse,
} from '@/src/lib/types';

function headerValue(headers: chrome.webRequest.HttpHeader[] | undefined, name: string): string | null {
  const h = headers?.find((x) => x.name.toLowerCase() === name);
  return h?.value ?? null;
}

async function buildItem(tabId: number, url: string, contentType: string | null, size: number | null) {
  const kind = classifyMedia(url, contentType);
  if (!kind) return null;
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (shouldIgnoreMedia(url, tab?.url)) return null;
  const item: MediaItem = {
    url,
    kind,
    contentType,
    size,
    pageTitle: tab?.title ?? '',
    pageUrl: tab?.url ?? '',
    timestamp: Date.now(),
  };
  return item;
}

/** Valida y acota un título recibido (viene de una página: no se confía en su forma). */
function parsePageTitle(raw: unknown): PageTitleInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { title, source } = raw as { title?: unknown; source?: unknown };
  if (typeof title !== 'string' || !isTitleSource(source)) return null;
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, 300);
  return clean === '' ? null : { title: clean, source };
}

async function storePageTitle(tabId: number, info: PageTitleInfo): Promise<void> {
  if (!(await setPageTitle(tabId, info))) return;
  const msg: BroadcastMessage = { type: 'pageTitleUpdate', tabId, pageTitle: info };
  chrome.runtime.sendMessage(msg).catch(() => undefined); // sin popup abierto no hay receptor
}

/** Pide al content script de la pestaña que relea el título ahora (al abrir el popup). Tolera páginas sin content script. */
async function refreshPageTitle(tabId: number): Promise<void> {
  try {
    const msg: ContentMessage = { type: 'detectPageTitle' };
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 800));
    const res: unknown = await Promise.race([chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }), timeout]);
    const info = parsePageTitle(res);
    if (info) await storePageTitle(tabId, info);
  } catch {
    /* pestaña sin content script (chrome://, tienda...): se usa lo ya guardado */
  }
}

const hlsInFlight = new Set<string>();
/** Fallos recientes de lectura por pestaña+URL, solo para acotar reintentos (no se recuerdan para siempre). */
const hlsFailures = new Map<string, HlsFailure>();

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/**
 * Descarga y clasifica un manifest HLS (master vs media) y lo registra en la pestaña.
 * Si no se puede leer (red, HTTP, no es una playlist) NO se registra: no aparece en el popup ni en el
 * badge, y si la URL se vuelve a detectar se reintenta de forma acotada. Live/DRM sí se registran
 * con su motivo.
 */
async function registerHls(tabId: number, item: MediaItem): Promise<void> {
  const tabState = await getTabState(tabId);
  if (tabState.items.some((i) => i.url === item.url && i.hls && !isFailedHls(i.hls))) return;
  const key = `${tabId}|${item.url}`;
  if (hlsInFlight.has(key)) return;
  if (!shouldRetryHls(hlsFailures.get(key), Date.now())) return;
  hlsInFlight.add(key);
  try {
    let hls: HlsInfo;
    try {
      const text = await fetchText(item.url);
      const playlist = parsePlaylist(text, item.url);
      if (playlist.type === 'master') {
        // Duración estimada: se lee la primera variante (mejor calidad) si es posible.
        let duration: number | null = null;
        const info = masterToInfo(playlist, null);
        const first = info.variants[0];
        if (first) {
          try {
            duration = parseMediaPlaylist(await fetchText(first.url), first.url).totalDuration;
          } catch {
            duration = null;
          }
        }
        hls = { ...info, durationSec: duration };
      } else {
        hls = mediaToInfo(playlist, item.url);
      }
    } catch (e) {
      if (e instanceof HlsError && (e.code === 'live' || e.code === 'protected')) {
        hls = errorInfo(item.url, e.message, 'unsupported');
      } else {
        // Diagnóstico: motivo real y URL con la query enmascarada (nunca tokens completos).
        const reason = e instanceof Error ? e.message : String(e);
        console.warn(`[video-grabber] No se pudo leer la playlist HLS (${reason}): ${maskUrl(item.url)}`);
        hlsFailures.set(key, recordHlsFailure(hlsFailures.get(key), Date.now()));
        return;
      }
    }
    hlsFailures.delete(key);
    await addHlsItem(tabId, { ...item, size: null, hls });
  } finally {
    hlsInFlight.delete(key);
  }
}

/** Punto de entrada común para medios detectados. */
async function ingest(tabId: number, item: MediaItem): Promise<void> {
  if (shouldIgnoreMedia(item.url, item.pageUrl)) return;
  if (item.kind === 'hls') await registerHls(tabId, item);
  else await addMedia(tabId, item);
}

/** Una descarga de este mismo origen ya está en curso (activa, en cola o pausada). */
async function isDuplicate(sourceUrl: string): Promise<boolean> {
  return (await listDownloads()).some((d) => d.sourceUrl === sourceUrl && isCancellable(d.status));
}

async function startHls(mediaId: string, variantUrl: string, baseName: string): Promise<StartDownloadResponse> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const state = tab?.id !== undefined ? await getTabState(tab.id) : { items: [], blobDetected: false };
  const item = state.items.find((i) => i.url === mediaId);
  if (!item?.hls) return { ok: false, error: 'No se encontró el video.' };
  if (shouldIgnoreMedia(item.url, tab?.url) || shouldIgnoreMedia(variantUrl, item.pageUrl)) return { ok: false, error: RESTRICTED_SITE_ERROR };
  if (item.hls.error) return { ok: false, error: item.hls.error };
  const variant = item.hls.variants.find((v) => v.url === variantUrl);
  if (!variant) return { ok: false, error: 'Calidad no válida.' };
  if (variant.audioUrl && shouldIgnoreMedia(variant.audioUrl, undefined)) return { ok: false, error: RESTRICTED_SITE_ERROR };
  if (await isDuplicate(variantUrl)) return { ok: false, error: 'Esa descarga ya está en curso.' };
  const id = crypto.randomUUID();
  // El usuario elige solo el nombre; la extensión (.mp4, o .ts si falla el transmux) la decide el motor.
  const title = sanitizeBaseName(baseName, defaultHlsBase(state.pageTitle?.title || item.pageTitle, variant.label), ['mp4', 'ts']);
  await createDownload(newDownload({ id, kind: 'hls', mediaId, sourceUrl: variantUrl, title, quality: variant.label, separateAudio: false, ...(variant.audioUrl ? { audioUrl: variant.audioUrl } : {}), tabId: tab?.id }));
  schedulePump();
  return { ok: true, id };
}

async function startDirect(mediaId: string, url: string, baseName: string): Promise<StartDownloadResponse> {
  if (!/^https?:/i.test(url)) return { ok: false, error: 'URL no válida.' };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const state = tab?.id !== undefined ? await getTabState(tab.id) : { items: [], blobDetected: false };
  const stored = state.items.find((i) => i.url === url);
  if (shouldIgnoreMedia(url, tab?.url) || (stored !== undefined && shouldIgnoreMedia(url, stored.pageUrl))) {
    return { ok: false, error: RESTRICTED_SITE_ERROR };
  }
  if (await isDuplicate(url)) return { ok: false, error: 'Esa descarga ya está en curso.' };
  const id = crypto.randomUUID();
  // Mismo cálculo que el popup: la extensión sale de la lista blanca o del Content-Type del medio ya guardado.
  const contentType = stored?.contentType ?? null;
  const filename = composeFilename(baseName, directExtension(url, contentType));
  await createDownload(newDownload({ id, kind: 'direct', mediaId, sourceUrl: url, title: filename, quality: '', separateAudio: false, requestedFilename: filename, tabId: tab?.id }));
  schedulePump();
  return { ok: true, id };
}

function newDownload(
  p: Pick<DownloadState, 'id' | 'kind' | 'mediaId' | 'sourceUrl' | 'title' | 'quality' | 'separateAudio'> & { requestedFilename?: string; audioUrl?: string; tabId?: number },
): DownloadState {
  const now = Date.now();
  return { ...p, status: 'queued', queuedAt: now, segmentsDone: 0, segmentsTotal: 0, bytes: 0, speed: 0, startedAt: now, createdAt: now };
}

// ---------------------------------------------------------------------------
// Cola: máximo MAX_CONCURRENT_DOWNLOADS activas. El estado vive en storage.session, así que
// la cola sobrevive al reinicio del service worker; aquí solo se aplican las decisiones de queue.ts.
// ---------------------------------------------------------------------------

let pumping: Promise<void> = Promise.resolve();

/** Arranca las descargas en cola que quepan. Las ejecuciones se serializan para no duplicar arranques. */
function schedulePump(): void {
  pumping = pumping.then(pump).catch(() => undefined);
}

async function pump(): Promise<void> {
  for (const id of selectToStart(await listDownloads())) {
    const d = await getDownload(id);
    if (d?.status === 'queued') await launch(d);
  }
}

/** Descargas cuyo `start` aún no fue confirmado por el offscreen: pausar/reanudar las gestiona `launch`. */
const starting = new Set<string>();

/** El motor ya no tiene esta descarga (el offscreen se reinició): error claro, se libera el cupo y avanza la cola. */
async function markEngineLost(id: string): Promise<void> {
  const cur = await getDownload(id);
  if (!cur || isFinished(cur.status)) return;
  await updateDownload(id, { status: 'error', engineLive: false, retryable: false, speed: 0, error: ENGINE_LOST_MESSAGE });
  await closeOffscreenIfIdle();
  schedulePump();
}

/** Mejor esfuerzo al reintentar: una URL más reciente del mismo archivo detectada en la pestaña de origen. */
async function freshUrlFor(d: DownloadState): Promise<string> {
  if (d.kind !== 'direct' || d.tabId === undefined) return d.sourceUrl;
  try {
    const state = await getTabState(d.tabId);
    return pickFreshUrl(state.items, d.sourceUrl, d.createdAt ?? d.startedAt) ?? d.sourceUrl;
  } catch {
    return d.sourceUrl;
  }
}

/** Pone en marcha (o reanuda) una descarga que acaba de recibir cupo. */
async function launch(d: DownloadState): Promise<void> {
  try {
    if (d.mode === 'single' && d.chromeDownloadId !== undefined) {
      // Una sola conexión (chrome.downloads), pausada antes: se reanuda.
      await updateDownload(d.id, { status: 'downloading' });
      await chrome.downloads.resume(d.chromeDownloadId);
      ensurePolling();
      return;
    }
    if (d.engineLive && !d.retryable) {
      // El motor conserva lo ya descargado: solo se reanuda.
      await updateDownload(d.id, { status: 'downloading', lastProgressAt: Date.now() });
      const res = await sendToEngine({ target: 'offscreen', type: 'resume', id: d.id });
      if (res.outcome === 'unknown') await markEngineLost(d.id);
      return;
    }
    // Arranque, o reintento (retryable pendiente): el motor reutiliza los trozos que conserve.
    const retrying = d.retryable === true;
    const url = retrying ? await freshUrlFor(d) : d.sourceUrl;
    const now = Date.now();
    await updateDownload(d.id, {
      status: 'downloading',
      engineLive: true,
      retryable: false,
      error: undefined,
      lastProgressAt: now,
      ...(retrying ? {} : { startedAt: now }),
      ...(url !== d.sourceUrl ? { sourceUrl: url } : {}),
    });
    starting.add(d.id);
    let res: Awaited<ReturnType<typeof sendToEngine>>;
    try {
      res = await sendToEngine({ target: 'offscreen', type: 'start', id: d.id, kind: d.kind, url, ...(d.audioUrl ? { audioUrl: d.audioUrl } : {}) });
    } finally {
      starting.delete(d.id);
    }
    if (retrying && !res.resumed && d.segmentsDone > 0) {
      await updateDownload(d.id, {
        segmentsDone: 0,
        bytes: 0,
        warning: 'Los trozos anteriores ya no estaban disponibles: la descarga empezó de cero.',
      });
    }
    // El usuario pudo pausar/cancelar mientras arrancaba el motor: se reenvía el estado actual.
    const cur = await getDownload(d.id);
    if (cur?.status === 'paused') await sendToOffscreen({ target: 'offscreen', type: 'pause', id: d.id }).catch(() => undefined);
    else if (cur?.status === 'cancelled') await sendToOffscreen({ target: 'offscreen', type: 'cancel', id: d.id }).catch(() => undefined);
  } catch (e) {
    const cur = await getDownload(d.id);
    if (cur && cur.status !== 'cancelled') {
      await updateDownload(d.id, {
        status: 'error',
        engineLive: false,
        retryable: false,
        speed: 0,
        error: e instanceof Error ? e.message : 'No se pudo iniciar la descarga.',
      });
    }
    await closeOffscreenIfIdle();
    schedulePump();
  }
}

/**
 * Watchdog: una descarga `downloading` sin progreso durante STALL_THRESHOLD_MS se resuelve preguntando al
 * offscreen: si ya no tiene el job es motor perdido; si lo tiene pero no avanza, se cancela con "Sin progreso".
 */
async function checkStalls(): Promise<void> {
  const stalled = findStalled(await listDownloads(), Date.now(), STALL_THRESHOLD_MS);
  if (stalled.length === 0) return;
  const { lost, stuck } = splitStalled(stalled, await listOffscreenIds());
  for (const id of lost) await markEngineLost(id);
  for (const id of stuck) {
    const cur = await getDownload(id);
    if (cur?.status !== 'downloading') continue;
    await updateDownload(id, { status: 'error', engineLive: false, retryable: false, speed: 0, error: STALLED_MESSAGE });
    await sendToOffscreen({ target: 'offscreen', type: 'cancel', id }).catch(() => undefined);
    await closeOffscreenIfIdle();
    schedulePump();
  }
}

/** Marca como error las descargas que el motor ya no tiene (p. ej. el offscreen se cerró o reinició). */
async function reconcile(): Promise<void> {
  const all = await listDownloads();
  const live = new Set(await listOffscreenIds());
  for (const d of all) {
    if (isFinished(d.status)) continue;
    if (d.mode === 'single') {
      if (d.chromeDownloadId === undefined) {
        await updateDownload(d.id, { status: 'error', speed: 0, error: 'La descarga se interrumpió al reiniciarse la extensión.' });
        continue;
      }
      const [item] = await chrome.downloads.search({ id: d.chromeDownloadId }).catch(() => []);
      if (!item) await updateDownload(d.id, { status: 'error', speed: 0, error: 'La descarga ya no existe en Chrome.' });
      else if (item.state === 'complete') await updateDownload(d.id, { status: 'completed', speed: 0 });
      else if (item.state === 'interrupted') await updateDownload(d.id, { status: 'error', speed: 0, error: 'La descarga fue interrumpida.' });
      else if (d.status === 'downloading') ensurePolling();
      continue;
    }
    const lostEngine = d.engineLive ? !live.has(d.id) : d.status === 'downloading' || d.status === 'assembling';
    if (lostEngine) {
      await updateDownload(d.id, {
        status: 'error',
        engineLive: false,
        speed: 0,
        error: 'La descarga se interrumpió porque el motor de descarga se detuvo. Vuelve a iniciarla.',
      });
    }
  }
  await closeOffscreenIfIdle();
  schedulePump();
}

// ---------------------------------------------------------------------------
// Descarga de una sola conexión con chrome.downloads (servidores sin soporte de rangos)
// ---------------------------------------------------------------------------

const singleMeters = new Map<string, SpeedMeter>();
let pollTimer: ReturnType<typeof setInterval> | undefined;

function ensurePolling(): void {
  pollTimer ??= setInterval(() => void pollSingle(), 1000);
}

/** chrome.downloads no avisa del avance: se consulta mientras haya descargas de una conexión activas. */
async function pollSingle(): Promise<void> {
  const singles = (await listDownloads()).filter((d) => d.mode === 'single' && d.status === 'downloading' && d.chromeDownloadId !== undefined);
  if (singles.length === 0) {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = undefined;
    singleMeters.clear();
    return;
  }
  for (const d of singles) {
    if (d.chromeDownloadId === undefined) continue;
    const [item] = await chrome.downloads.search({ id: d.chromeDownloadId }).catch(() => []);
    if (!item || item.state !== 'in_progress') continue;
    let meter = singleMeters.get(d.id);
    if (!meter) singleMeters.set(d.id, (meter = new SpeedMeter()));
    await updateDownload(d.id, {
      bytes: item.bytesReceived,
      ...(item.totalBytes > 0 ? { bytesTotal: item.totalBytes } : {}),
      speed: meter.sample(item.bytesReceived),
    });
  }
}

async function startSingle(d: DownloadState): Promise<void> {
  await updateDownload(d.id, { engineLive: false, mode: 'single' });
  await closeOffscreenIfIdle();
  try {
    const chromeDownloadId = await chrome.downloads.download({ url: d.sourceUrl, ...(d.requestedFilename ? { filename: d.requestedFilename } : {}) });
    const cur = await updateDownload(d.id, { chromeDownloadId });
    if (cur?.status === 'cancelled') await chrome.downloads.cancel(chromeDownloadId).catch(() => undefined);
    else if (cur && cur.status !== 'downloading') await chrome.downloads.pause(chromeDownloadId).catch(() => undefined); // pausada mientras se sondeaba
    else ensurePolling();
  } catch (e) {
    await updateDownload(d.id, { status: 'error', speed: 0, error: e instanceof Error ? e.message : 'Error de descarga' });
    schedulePump();
  }
}

async function finishEngine(id: string, objectUrl: string, ext: 'mp4' | 'ts' | undefined, warning: string | undefined): Promise<void> {
  const d = await getDownload(id);
  const decision = decideEngineEvent(d, 'engineFinished');
  if (decision !== 'apply' || !d) {
    // Descarga ya cerrada (cancelada, error del watchdog...) o inexistente: no se resucita; se libera el archivo.
    if (decision === 'ignore-and-revoke') await sendToOffscreen({ target: 'offscreen', type: 'revoke', id }).catch(() => undefined);
    await closeOffscreenIfIdle();
    return;
  }
  const filename = d.kind === 'direct' ? (d.requestedFilename ?? 'video.mp4') : composeFilename(d.title, ext ?? 'mp4');
  try {
    const chromeDownloadId = await chrome.downloads.download({ url: objectUrl, filename });
    await updateDownload(id, { status: 'completed', engineLive: false, speed: 0, filename, objectUrl, chromeDownloadId, ...(warning ? { warning } : {}) });
  } catch (e) {
    await updateDownload(id, { status: 'error', engineLive: false, speed: 0, error: e instanceof Error ? e.message : 'Error al guardar el archivo' });
    await sendToOffscreen({ target: 'offscreen', type: 'revoke', id }).catch(() => undefined);
    await closeOffscreenIfIdle();
  }
  schedulePump();
}

async function releaseObjectUrl(id: string): Promise<void> {
  await sendToOffscreen({ target: 'offscreen', type: 'revoke', id }).catch(() => undefined);
  await updateDownload(id, { objectUrl: undefined });
  await closeOffscreenIfIdle();
}

async function cancelDownload(id: string): Promise<void> {
  const d = await getDownload(id);
  if (!d || !isCancellable(d.status)) return;
  await updateDownload(id, { status: 'cancelled', speed: 0, engineLive: false });
  if (d.mode === 'single' && d.chromeDownloadId !== undefined) await chrome.downloads.cancel(d.chromeDownloadId).catch(() => undefined);
  else if (d.engineLive) await sendToOffscreen({ target: 'offscreen', type: 'cancel', id }).catch(() => undefined);
  singleMeters.delete(id);
  await closeOffscreenIfIdle();
  schedulePump();
}

async function pauseDownload(id: string): Promise<SimpleResponse> {
  const d = await getDownload(id);
  if (d?.status !== 'downloading') return { ok: true }; // en ensamblado no se puede pausar
  if (d.mode === 'single' && d.chromeDownloadId !== undefined) {
    try {
      await chrome.downloads.pause(d.chromeDownloadId);
    } catch {
      return { ok: false, error: 'No se pudo pausar esta descarga.' };
    }
  } else if (d.engineLive && !starting.has(id)) {
    // Primero el motor: si ya está ensamblando o ya no existe, el estado no debe pasar a "Pausada".
    const res = await sendToEngine({ target: 'offscreen', type: 'pause', id }).catch(() => ({ outcome: 'unknown' as const, resumed: false }));
    if (res.outcome === 'assembling') return { ok: true };
    if (res.outcome === 'unknown') {
      await markEngineLost(id);
      return { ok: true };
    }
  }
  await updateDownload(id, { status: 'paused', speed: 0 });
  singleMeters.delete(id);
  schedulePump(); // libera cupo
  return { ok: true };
}

/** Reanudar = volver al final de la cola; arranca al instante si hay cupo. */
async function resumeDownload(id: string): Promise<void> {
  const d = await getDownload(id);
  if (d?.status !== 'paused') return;
  await updateDownload(id, { status: 'queued', queuedAt: Date.now() });
  schedulePump();
}

/** Vuelve a encolar una descarga con error reintentable; al tocarle cupo el motor pide solo los trozos que faltan. */
async function retryDownload(id: string): Promise<SimpleResponse> {
  const d = await getDownload(id);
  const decision = decideRetry(d);
  if (decision === 'already-queued') return { ok: true }; // doble clic: ya está en cola por un reintento previo
  if (decision !== 'enqueue') return { ok: false, error: 'Esta descarga no se puede reintentar.' };
  // `retryable` se mantiene como marca de "reintento pendiente" hasta que launch() la consuma.
  await updateDownload(id, { status: 'queued', queuedAt: Date.now(), error: undefined, warning: undefined });
  schedulePump();
  return { ok: true };
}

async function clearFinished(ids: string[] | undefined): Promise<void> {
  const all = await listDownloads();
  const removable = all
    // Con objectUrl pendiente Chrome aún está guardando el archivo: se limpia cuando termine.
    .filter((d) => isFinished(d.status) && !d.objectUrl && (ids === undefined || ids.includes(d.id)));
  await removeDownloads(removable.map((d) => d.id));
  // Los trozos que el motor conservaba para reintentar se liberan al limpiar.
  const retained = removable.filter((d) => d.engineLive);
  if (retained.length > 0 && (await chrome.offscreen.hasDocument())) {
    for (const d of retained) await sendToOffscreen({ target: 'offscreen', type: 'cancel', id: d.id }).catch(() => undefined);
  }
  if (retained.length > 0) await closeOffscreenIfIdle();
}

export default defineBackground(() => {
  // Solo observa; no bloquea ni modifica peticiones.
  chrome.webRequest.onResponseStarted.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const contentType = headerValue(details.responseHeaders, 'content-type');
      const length = headerValue(details.responseHeaders, 'content-length');
      const size = length !== null && Number.isFinite(Number(length)) ? Number(length) : null;
      void buildItem(details.tabId, details.url, contentType, size).then((item) => {
        if (item && !isTinyDirectMedia(item.kind, item.size)) return ingest(details.tabId, item);
      });
    },
    { urls: ['<all_urls>'] },
    ['responseHeaders'],
  );

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading' && changeInfo.url) void clearTab(tabId);
  });
  chrome.tabs.onRemoved.addListener((tabId) => void clearTab(tabId));

  chrome.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
    switch (message.type) {
      case 'getMedia': {
        void (async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id !== undefined) await refreshPageTitle(tab.id);
          const state = tab?.id !== undefined ? await getTabState(tab.id) : { items: [], blobDetected: false };
          const res: GetMediaResponse = {
            ok: true,
            items: state.items.filter(isVisibleMedia),
            blobDetected: state.blobDetected,
            pageTitle: state.pageTitle ?? null,
            tabId: tab?.id ?? null,
          };
          sendResponse(res);
        })();
        return true;
      }
      case 'pageTitle': {
        const tabId = sender.tab?.id;
        const info = parsePageTitle(message);
        if (tabId === undefined || sender.frameId !== 0 || !info) return false;
        void storePageTitle(tabId, info).then(() => sendResponse({ ok: true } satisfies SimpleResponse));
        return true;
      }
      case 'reportMedia': {
        const tabId = sender.tab?.id;
        if (tabId === undefined) return false;
        void (async () => {
          for (const reported of message.items) {
            // Solo http(s): data:, file:, javascript:, chrome-extension:, ftp:, blob:... no son medios descargables.
            if (!isHttpUrl(reported.url)) continue;
            if (shouldIgnoreMedia(reported.url, sender.tab?.url)) continue;
            const item = await buildItem(tabId, reported.url, null, null);
            // Un <video src> http(s) sin extensión reconocible es legítimo; su extensión de guardado se decide al descargar.
            const final: MediaItem =
              item ?? {
                url: reported.url,
                kind: 'direct',
                contentType: null,
                size: null,
                pageTitle: sender.tab?.title ?? '',
                pageUrl: sender.tab?.url ?? '',
                timestamp: Date.now(),
              };
            await ingest(tabId, final);
          }
          if (message.blobDetected) await setBlobDetected(tabId);
          sendResponse({ ok: true } satisfies SimpleResponse);
        })();
        return true;
      }
      case 'startHlsDownload': {
        void startHls(message.mediaId, message.variantUrl, message.baseName).then(sendResponse);
        return true;
      }
      case 'startDirectDownload': {
        void startDirect(message.mediaId, message.url, message.baseName).then(sendResponse);
        return true;
      }
      case 'cancelDownload': {
        void cancelDownload(message.id).then(() => sendResponse({ ok: true } satisfies SimpleResponse));
        return true;
      }
      case 'pauseDownload': {
        void pauseDownload(message.id).then(sendResponse);
        return true;
      }
      case 'resumeDownload': {
        void resumeDownload(message.id).then(() => sendResponse({ ok: true } satisfies SimpleResponse));
        return true;
      }
      case 'retryDownload': {
        void retryDownload(message.id).then(sendResponse);
        return true;
      }
      case 'clearFinished': {
        void clearFinished(message.ids).then(() => sendResponse({ ok: true } satisfies SimpleResponse));
        return true;
      }
      case 'getDownloads': {
        void listDownloads().then((downloads) => sendResponse({ ok: true, downloads } satisfies GetDownloadsResponse));
        return true;
      }
      case 'engineProgress': {
        void (async () => {
          const d = await getDownload(message.id);
          if (!d || shouldIgnoreEngineEvent(d, 'engineProgress')) return;
          const running = holdsSlot(d.status);
          await updateDownload(message.id, {
            ...(running ? { status: message.phase } : {}), // pausada/en cola: lo ya descargado cuenta, pero no cambia el estado
            segmentsDone: message.segmentsDone,
            segmentsTotal: message.segmentsTotal,
            bytes: message.bytes,
            ...(message.bytesTotal !== undefined ? { bytesTotal: message.bytesTotal } : {}),
            speed: running ? message.speed : 0,
            ...(running ? { lastProgressAt: Date.now() } : {}),
          });
        })();
        return false;
      }
      case 'engineFinished': {
        void finishEngine(message.id, message.objectUrl, message.ext, message.warning);
        return false;
      }
      case 'engineFailed': {
        void (async () => {
          const d = await getDownload(message.id);
          // Si el background ya cerró la descarga (cancelada, "Sin progreso" del watchdog...), el evento tardío no la sobrescribe.
          if (d && !shouldIgnoreEngineEvent(d, 'engineFailed')) {
            // Reintentable: el motor conserva los trozos, así que el documento debe seguir vivo (engineLive).
            const retryable = !message.cancelled && message.retryable === true;
            await updateDownload(
              message.id,
              message.cancelled
                ? { status: 'cancelled', speed: 0, engineLive: false }
                : { status: 'error', error: message.error, speed: 0, engineLive: retryable, retryable },
            );
          }
          await closeOffscreenIfIdle();
          schedulePump();
        })();
        return false;
      }
      case 'engineReleased': {
        void (async () => {
          const d = await getDownload(message.id);
          // Venció la retención: un reintento empezaría de cero (se mantiene `retryable`).
          if (d?.retryable) await updateDownload(message.id, { engineLive: false });
          await closeOffscreenIfIdle();
        })();
        return false;
      }
      case 'directFallback': {
        void (async () => {
          const d = await getDownload(message.id);
          if (d && !isFinished(d.status)) await startSingle(d);
        })();
        return false;
      }
    }
    return false;
  });

  // Cuando el archivo ya se guardó (o falló), se libera la URL de objeto del offscreen.
  chrome.downloads.onChanged.addListener((delta) => {
    const state = delta.state?.current;
    if (state !== 'complete' && state !== 'interrupted') return;
    void (async () => {
      const d = await findByChromeDownloadId(delta.id);
      if (!d) return;
      if (d.mode === 'single') {
        // Descarga de una sola conexión: el fin del archivo en Chrome es el fin de la descarga.
        if (isFinished(d.status)) return;
        if (state === 'complete') {
          const [item] = await chrome.downloads.search({ id: delta.id }).catch(() => []);
          const filename = item?.filename.split(/[\\/]/).pop();
          await updateDownload(d.id, { status: 'completed', speed: 0, ...(item ? { bytes: item.bytesReceived } : {}), ...(filename ? { filename } : {}) });
        } else {
          await updateDownload(d.id, { status: 'error', speed: 0, error: 'La descarga fue interrumpida.' });
        }
        singleMeters.delete(d.id);
        schedulePump();
        return;
      }
      if (state === 'interrupted') await updateDownload(d.id, { status: 'error', error: 'El guardado del archivo fue interrumpido.' });
      await releaseObjectUrl(d.id);
    })();
  });

  // Sin permiso `alarms`: un intervalo normal basta (si el worker se apaga, reconcile() cubre el arranque).
  setInterval(() => void checkStalls().catch(() => undefined), WATCHDOG_INTERVAL_MS);

  // Al (re)iniciar el service worker se verifica que las descargas persistidas sigan vivas.
  void reconcile();
});
