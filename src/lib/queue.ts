/**
 * Cola de descargas (lógica pura): máximo de descargas activas a la vez, orden FIFO.
 * El background aplica estas decisiones; el estado vive en chrome.storage.session.
 */
import type { DownloadStatus } from './types';

/** Máximo de descargas activas simultáneas (el resto queda "En cola"). Único lugar para cambiarlo. */
export const MAX_CONCURRENT_DOWNLOADS = 3;

export interface QueueEntry {
  id: string;
  status: DownloadStatus;
  /** Instante de entrada a la cola (menor = antes). */
  queuedAt: number;
}

/** Ocupan cupo las descargas que están trabajando; las pausadas y en cola no. */
export function holdsSlot(status: DownloadStatus): boolean {
  return status === 'downloading' || status === 'assembling';
}

/** Se pueden cancelar (cualquier estado no terminal). */
export function isCancellable(status: DownloadStatus): boolean {
  return holdsSlot(status) || status === 'queued' || status === 'paused';
}

/** Estado terminal: se puede limpiar de la lista. */
export function isFinished(status: DownloadStatus): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'error';
}

export function freeSlots(entries: readonly QueueEntry[], max = MAX_CONCURRENT_DOWNLOADS): number {
  return Math.max(0, max - entries.filter((e) => holdsSlot(e.status)).length);
}

/** Entradas en cola ordenadas FIFO (desempate estable por orden de aparición). */
function queuedInOrder(entries: readonly QueueEntry[]): QueueEntry[] {
  return entries
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.status === 'queued')
    .sort((a, b) => a.e.queuedAt - b.e.queuedAt || a.i - b.i)
    .map(({ e }) => e);
}

/** Ids en cola que deben arrancar ahora: tantos como cupos libres, en orden FIFO. */
export function selectToStart(entries: readonly QueueEntry[], max = MAX_CONCURRENT_DOWNLOADS): string[] {
  return queuedInOrder(entries)
    .slice(0, freeSlots(entries, max))
    .map((e) => e.id);
}

/** Posición (base 1) de cada descarga en cola. */
export function queuePositions(entries: readonly QueueEntry[]): Map<string, number> {
  return new Map(queuedInOrder(entries).map((e, i) => [e.id, i + 1]));
}
