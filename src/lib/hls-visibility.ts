/**
 * Reglas puras de visibilidad de medios y diagnóstico de playlists HLS fallidas
 * (sin APIs de Chrome, para poder probarlas).
 */
import type { HlsInfo, MediaItem } from './types';

/** Error explícito de contenido no soportado (live/DRM): se muestra con su motivo. */
export function isUnsupportedHls(hls: HlsInfo): boolean {
  return hls.error !== undefined && hls.errorKind === 'unsupported';
}

/** La playlist no se pudo leer (red, HTTP, parseo): no se muestra ni se cuenta. */
export function isFailedHls(hls: HlsInfo | undefined): boolean {
  return hls?.error !== undefined && hls.errorKind !== 'unsupported';
}

/** Lo que el popup lista y lo que cuenta el badge. */
export function isVisibleMedia(item: MediaItem): boolean {
  if (item.hidden) return false;
  return !isFailedHls(item.hls);
}

export function visibleCount(items: MediaItem[]): number {
  return items.filter(isVisibleMedia).length;
}

/** Segmento de ruta que parece un token: >= 24 caracteres alfanuméricos, "-", "_" (base64url, con "=" final opcional). */
const TOKEN_SEGMENT = /^[A-Za-z0-9_-]{24,}=*$/;

/** Enmascara un segmento de ruta con aspecto de token; conserva la extensión (".m3u8"). */
function maskSegment(segment: string): string {
  const dot = segment.lastIndexOf('.');
  const stem = dot > 0 ? segment.slice(0, dot) : segment;
  const ext = dot > 0 ? segment.slice(dot) : '';
  return TOKEN_SEGMENT.test(stem) ? `***${ext}` : segment;
}

/**
 * URL apta para logs y mensajes de error: conserva origen y ruta, enmascara los valores de la query,
 * los segmentos de ruta largos que parecen tokens y descarta el hash.
 */
export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    const keys = [...new Set(u.searchParams.keys())];
    const query = keys.length > 0 ? `?${keys.map((k) => `${k}=***`).join('&')}` : '';
    const path = u.pathname.split('/').map(maskSegment).join('/');
    return `${u.origin}${path}${query}`;
  } catch {
    return '(url inválida)';
  }
}

// Reintento acotado de playlists fallidas: no se recuerdan para siempre.
export const HLS_RETRY_DELAY_MS = 3000;
export const HLS_MAX_ATTEMPTS = 3;
export const HLS_RETRY_RESET_MS = 60_000;

export interface HlsFailure {
  attempts: number;
  lastAt: number;
}

/** ¿Se puede volver a intentar leer una playlist que falló antes? */
export function shouldRetryHls(failure: HlsFailure | undefined, now: number): boolean {
  if (!failure) return true;
  const elapsed = now - failure.lastAt;
  if (elapsed >= HLS_RETRY_RESET_MS) return true; // pasó suficiente tiempo: se empieza de cero
  return failure.attempts < HLS_MAX_ATTEMPTS && elapsed >= HLS_RETRY_DELAY_MS;
}

/** Registra un nuevo fallo (reinicia el contador si el anterior es antiguo). */
export function recordHlsFailure(prev: HlsFailure | undefined, now: number): HlsFailure {
  if (!prev || now - prev.lastAt >= HLS_RETRY_RESET_MS) return { attempts: 1, lastAt: now };
  return { attempts: prev.attempts + 1, lastAt: now };
}
