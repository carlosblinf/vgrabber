/**
 * Watchdog de descargas colgadas (lógica pura). El background lo ejecuta con un `setInterval`
 * normal (sin permiso `alarms`) y aplica las decisiones.
 */
import { REQUEST_TIMEOUT_MS } from './engine-utils';
import type { DownloadState } from './types';

/**
 * Una descarga `downloading` sin señal de vida durante este tiempo se considera estancada.
 * Relación entre las tres constantes de tiempo:
 *  - REQUEST_TIMEOUT_MS (90 s): una petición colgada se aborta y se reintenta (con su backoff).
 *  - Los motores emiten un latido (progreso) en cada petición completada, reintento programado,
 *    timeout y bajada de hilos, así que con red lenta pero viva el hueco entre señales es <= ~REQUEST_TIMEOUT_MS.
 *  - STALL_THRESHOLD_MS (2 x REQUEST_TIMEOUT_MS = 180 s): solo si ni el timeout ni los reintentos dan señal
 *    en ese tiempo el motor se considera realmente colgado. Debe ser > REQUEST_TIMEOUT_MS para que actúen primero.
 *  - WATCHDOG_INTERVAL_MS (15 s): cada cuánto se comprueba; añade como mucho 15 s de retraso a la detección.
 */
export const STALL_THRESHOLD_MS = 2 * REQUEST_TIMEOUT_MS;
/** Cada cuánto revisa el background. */
export const WATCHDOG_INTERVAL_MS = 15_000;
export const STALLED_MESSAGE = 'Sin progreso: la descarga se detuvo. Vuelve a intentarlo.';

type Stallable = Pick<DownloadState, 'id' | 'status' | 'mode' | 'engineLive' | 'lastProgressAt' | 'startedAt'>;

/** Ids de las descargas de motor (offscreen) que llevan más de `thresholdMs` sin progreso. */
export function findStalled(downloads: readonly Stallable[], now: number, thresholdMs = STALL_THRESHOLD_MS): string[] {
  return downloads
    .filter((d) => d.status === 'downloading' && d.engineLive === true && d.mode !== 'single')
    .filter((d) => now - (d.lastProgressAt ?? d.startedAt) > thresholdMs)
    .map((d) => d.id);
}

/** Separa las estancadas según el offscreen siga teniendo el job (`stuck`) o ya no (`lost`). */
export function splitStalled(stalled: readonly string[], liveIds: readonly string[]): { lost: string[]; stuck: string[] } {
  const live = new Set(liveIds);
  return { lost: stalled.filter((id) => !live.has(id)), stuck: stalled.filter((id) => live.has(id)) };
}
