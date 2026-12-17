import type { MediaKind } from './types';

const DIRECT_EXT = ['mp4', 'webm', 'mkv', 'mov', 'mp3', 'm4a'];
const SEGMENT_EXT = ['ts', 'm4s'];

const HLS_TYPES = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'];
const DASH_TYPES = ['application/dash+xml'];

export function getExtension(url: string): string {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return '';
  }
  const last = pathname.split('/').pop() ?? '';
  const dot = last.lastIndexOf('.');
  return dot >= 0 ? last.slice(dot + 1).toLowerCase() : '';
}

/** Solo http(s): lo único que se acepta como origen de un medio descargable. */
export function isHttpUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeType(contentType: string | null | undefined): string {
  return (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** Decide el tipo de medio, o null si debe ignorarse (segmentos, no-medios). */
export function classifyMedia(url: string, contentType?: string | null): MediaKind | null {
  if (!/^https?:/i.test(url)) return null;
  const ext = getExtension(url);
  if (SEGMENT_EXT.includes(ext)) return null;

  const type = normalizeType(contentType);
  if (ext === 'm3u8' || HLS_TYPES.includes(type)) return 'hls';
  if (ext === 'mpd' || DASH_TYPES.includes(type)) return 'dash';
  if (type.startsWith('video/') || type.startsWith('audio/')) {
    // video/mp2t suele ser un segmento HLS
    if (type === 'video/mp2t') return null;
    return 'direct';
  }
  if (DIRECT_EXT.includes(ext)) return 'direct';
  return null;
}

/**
 * Tamaño (bytes) por debajo del cual un recurso DIRECT detectado por webRequest no se lista: son
 * segmentos de inicialización (`init.mp4`, 700-900 B) de listas HLS fMP4, inútiles para el usuario.
 * No aplica a los medios reportados por el content script (<video>/<audio>).
 */
export const MIN_DIRECT_MEDIA_BYTES = 50 * 1024;

/** true si el recurso es DIRECT con tamaño conocido menor que MIN_DIRECT_MEDIA_BYTES (tamaño desconocido: se muestra). */
export function isTinyDirectMedia(kind: MediaKind, size: number | null): boolean {
  return kind === 'direct' && size !== null && size < MIN_DIRECT_MEDIA_BYTES;
}
