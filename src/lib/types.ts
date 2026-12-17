import type { PageTitleInfo } from './player-title';

export type { PageTitleInfo, TitleSource } from './player-title';

export type MediaKind = 'direct' | 'hls' | 'dash';

/** Calidad (variante) de un HLS. */
export interface HlsVariantInfo {
  url: string;
  /** Bitrate en bits/s, si se conoce. */
  bandwidth: number | null;
  /** Ej. "1280x720". */
  resolution: string | null;
  height: number | null;
  /** Etiqueta legible: "720p", "1500 kbps" o "Auto". */
  label: string;
  /** La variante no trae audio propio (audio en rendición separada, que se baja y se une). */
  separateAudio: boolean;
  /** Playlist de la rendición de audio elegida; null si el audio va embebido en el video. */
  audioUrl: string | null;
  /** Idioma/nombre del audio elegido, solo para mostrarlo. */
  audioLabel: string | null;
}

/** Información de un manifest HLS ya analizado por el background. */
export interface HlsInfo {
  role: 'master' | 'media';
  /** Para "media" contiene una única entrada con la propia URL. */
  variants: HlsVariantInfo[];
  /** Duración total en segundos, si se conoce. */
  durationSec: number | null;
  /** URLs de playlists hijas (variantes/rendiciones) para ocultar duplicados. */
  childUrls: string[];
  /** Motivo por el que no se puede descargar (DRM, live, error de red). */
  error?: string;
  /**
   * 'unsupported': live/DRM, se muestra con su motivo. 'failed': no se pudo leer la lista (red/HTTP/parseo),
   * no se muestra. Un error sin tipo (datos antiguos) se trata como 'failed'.
   */
  errorKind?: 'unsupported' | 'failed';
}

export interface MediaItem {
  url: string;
  kind: MediaKind;
  contentType: string | null;
  /** Tamaño en bytes (Content-Length), si se conoce. */
  size: number | null;
  pageTitle: string;
  pageUrl: string;
  timestamp: number;
  /** Datos HLS (solo kind === 'hls' ya analizado). */
  hls?: HlsInfo;
  /** Oculto en la lista (media playlist que pertenece a un master). */
  hidden?: boolean;
}

/** Medio reportado por el content script (sin datos de red). */
export interface ReportedMedia {
  url: string;
  tagName: string;
}

/**
 * queued: esperando cupo (máx. MAX_CONCURRENT_DOWNLOADS activas); paused: detenida por el usuario
 * (no ocupa cupo); downloading/assembling: activas (ocupan cupo).
 */
export type DownloadStatus = 'queued' | 'downloading' | 'paused' | 'assembling' | 'completed' | 'error' | 'cancelled';

/** Estado de una descarga (HLS o directa); vive en chrome.storage.session. */
export interface DownloadState {
  id: string;
  kind: 'hls' | 'direct';
  mediaId: string;
  /** URL que se descarga (variante HLS o archivo directo). */
  sourceUrl: string;
  /** Nombre base elegido (sin extensión). */
  title: string;
  /** Calidad HLS; vacío en descargas directas. */
  quality: string;
  status: DownloadStatus;
  /** Momento en que entró (o volvió a entrar) a la cola; ordena la cola FIFO. */
  queuedAt: number;
  /**
   * parallel: motor del offscreen (HLS o directo por rangos); single: una sola conexión con
   * chrome.downloads (servidor sin rangos). Indefinido hasta que se sabe (directos).
   */
  mode?: 'parallel' | 'single';
  /** El motor del offscreen tiene (o debe tener) estado de esta descarga en memoria. */
  engineLive?: boolean;
  /** Segmentos HLS o trozos de un directo. */
  segmentsDone: number;
  segmentsTotal: number;
  bytes: number;
  /** Tamaño total en bytes, si se conoce. */
  bytesTotal?: number;
  /** Bytes por segundo. */
  speed: number;
  error?: string;
  warning?: string;
  /** Legado: ya no se usa para HLS soportado (el audio separado se une); siempre false. */
  separateAudio: boolean;
  /** Playlist de audio HLS que se baja y se une con el video; solo HLS con audio separado. */
  audioUrl?: string;
  /** Nombre pedido para descargas directas. */
  requestedFilename?: string;
  filename?: string;
  /** URL de objeto pendiente de revocar (creada por el offscreen document). */
  objectUrl?: string;
  chromeDownloadId?: number;
  startedAt: number;
  /** Cuándo se creó la descarga (no cambia al reintentar); sirve para buscar una URL más reciente. */
  createdAt?: number;
  /** Pestaña desde la que se pidió: de ahí se busca una URL fresca al reintentar. */
  tabId?: number;
  /** Último `engineProgress` recibido (o el arranque/reanudación); lo usa el watchdog. */
  lastProgressAt?: number;
  /**
   * Con `status: 'error'`: el motor conserva los trozos y se puede pulsar Reintentar. Con `status: 'queued'`:
   * reintento pendiente (al tocarle cupo el motor reutiliza lo ya bajado).
   */
  retryable?: boolean;
}

/** Progreso reportado por los motores (HLS o directo). */
export interface HlsProgressInfo {
  segmentsDone: number;
  segmentsTotal: number;
  bytes: number;
  bytesTotal?: number;
  speed: number;
  phase: 'downloading' | 'assembling';
}

/** Mensajes dirigidos al background. */
export type Message =
  | { type: 'getMedia' }
  /** El content script informa del título detectado (episodio) de la pestaña. */
  | ({ type: 'pageTitle' } & PageTitleInfo)
  | { type: 'reportMedia'; items: ReportedMedia[]; blobDetected: boolean }
  /** `baseName`: nombre elegido por el usuario, sin extensión (la pone el motor). */
  | { type: 'startHlsDownload'; mediaId: string; variantUrl: string; baseName: string }
  | { type: 'startDirectDownload'; mediaId: string; url: string; baseName: string }
  | { type: 'cancelDownload'; id: string }
  | { type: 'pauseDownload'; id: string }
  | { type: 'resumeDownload'; id: string }
  /** Vuelve a encolar una descarga con error reintentable; solo se piden los trozos que faltan. */
  | { type: 'retryDownload'; id: string }
  /** Quita descargas completadas/canceladas/con error (todas, o solo `ids`). */
  | { type: 'clearFinished'; ids?: string[] }
  | { type: 'getDownloads' }
  // Eventos del offscreen document hacia el background
  | ({ type: 'engineProgress'; id: string } & HlsProgressInfo)
  | { type: 'engineFinished'; id: string; objectUrl: string; ext?: 'mp4' | 'ts'; warning?: string }
  /** `retryable`: el motor conserva los trozos ya bajados (directas por rangos) durante RETRY_RETENTION_MS. */
  | { type: 'engineFailed'; id: string; error: string; cancelled: boolean; retryable?: boolean }
  /** El motor liberó un job conservado (venció la retención): un reintento empezaría de cero. */
  | { type: 'engineReleased'; id: string }
  /** El servidor no soporta rangos: el background descarga con una sola conexión. */
  | { type: 'directFallback'; id: string };

/**
 * Mensajes del background al offscreen document. Respuesta (ver offscreen-protocol.ts):
 * `{ ok: true }` | `{ ok: true, resumed }` (start) | `{ ok: true, ids }` (listActive) |
 * `{ ok: false, error: 'unknown' | 'assembling' }`.
 */
export type OffscreenMessage =
  | { target: 'offscreen'; type: 'start'; id: string; kind: 'hls' | 'direct'; url: string; audioUrl?: string }
  | { target: 'offscreen'; type: 'pause'; id: string }
  | { target: 'offscreen'; type: 'resume'; id: string }
  | { target: 'offscreen'; type: 'cancel'; id: string }
  | { target: 'offscreen'; type: 'revoke'; id: string }
  /** Pide los ids de las descargas que el motor conserva en memoria. */
  | { target: 'offscreen'; type: 'listActive' };

/** Mensajes del background al content script. */
export type ContentMessage = { type: 'detectPageTitle' };

/** Difusión del background hacia el popup. */
export type BroadcastMessage =
  | { type: 'pageTitleUpdate'; tabId: number; pageTitle: PageTitleInfo }
  | { type: 'downloadUpdate'; download: DownloadState }
  | { type: 'downloadsRemoved'; ids: string[] };

export type GetMediaResponse = { ok: true; items: MediaItem[]; blobDetected: boolean; pageTitle: PageTitleInfo | null; tabId: number | null };
export type SimpleResponse = { ok: true } | { ok: false; error: string };
export type StartDownloadResponse = { ok: true; id: string } | { ok: false; error: string };
export type StartHlsResponse = StartDownloadResponse;
export type GetDownloadsResponse = { ok: true; downloads: DownloadState[] };
