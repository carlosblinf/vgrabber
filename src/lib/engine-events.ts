/**
 * Decide qué hace el background con un evento `engine*` del offscreen (lógica pura).
 * Si el background ya cerró la descarga (watchdog, cancelación, error), los eventos tardíos del motor
 * (p. ej. el `engineFailed{cancelled}` que provoca el propio cancel del watchdog) no deben sobrescribirla.
 */
import { isFinished } from './queue';
import type { DownloadState } from './types';

export type EngineEventType = 'engineProgress' | 'engineFinished' | 'engineFailed';

export type EngineEventDecision =
  | 'apply'
  /** Se descarta el evento. */
  | 'ignore'
  /** Se descarta y, como trae un archivo (engineFinished), hay que revocar su URL de objeto. */
  | 'ignore-and-revoke';

export function decideEngineEvent(download: Pick<DownloadState, 'status'> | undefined, type: EngineEventType): EngineEventDecision {
  if (download === undefined) return type === 'engineFinished' ? 'ignore-and-revoke' : 'ignore';
  if (!isFinished(download.status)) return 'apply';
  // `completed` con un engineFinished duplicado: la URL de objeto sigue en uso por chrome.downloads.
  if (type === 'engineFinished' && download.status !== 'completed') return 'ignore-and-revoke';
  return 'ignore';
}

export function shouldIgnoreEngineEvent(download: Pick<DownloadState, 'status'> | undefined, type: EngineEventType): boolean {
  return decideEngineEvent(download, type) !== 'apply';
}

/** Qué hacer al pedir "Reintentar": encolar, responder ok sin hacer nada (doble clic) o rechazar. */
export function decideRetry(download: Pick<DownloadState, 'status' | 'retryable'> | undefined): 'enqueue' | 'already-queued' | 'not-retryable' {
  if (download?.status === 'queued' && download.retryable === true) return 'already-queued'; // `retryable` es la marca de reintento pendiente
  if (download?.status === 'error' && download.retryable === true) return 'enqueue';
  return 'not-retryable';
}
