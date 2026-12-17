import { describe, expect, it } from 'vitest';
import { MAX_CONCURRENT_DOWNLOADS, type QueueEntry, freeSlots, isCancellable, isFinished, queuePositions, selectToStart } from './queue';
import type { DownloadStatus } from './types';

let clock = 0;
const entry = (id: string, status: DownloadStatus, queuedAt = clock++): QueueEntry => ({ id, status, queuedAt });

/** Simula el "pump" del background: promueve en cola -> downloading según selectToStart. */
function pump(entries: QueueEntry[]): QueueEntry[] {
  const start = new Set(selectToStart(entries));
  return entries.map((e) => (start.has(e.id) ? { ...e, status: 'downloading' } : e));
}
const set = (entries: QueueEntry[], id: string, status: DownloadStatus, queuedAt?: number): QueueEntry[] =>
  entries.map((e) => (e.id === id ? { ...e, status, queuedAt: queuedAt ?? e.queuedAt } : e));
const statuses = (entries: QueueEntry[]): string => entries.map((e) => `${e.id}:${e.status}`).join(' ');

describe('queue', () => {
  it('el máximo es 3', () => {
    expect(MAX_CONCURRENT_DOWNLOADS).toBe(3);
  });

  it('respeta el máximo de 3 activas y deja el resto en cola', () => {
    let q = ['a', 'b', 'c', 'd', 'e'].map((id) => entry(id, 'queued'));
    q = pump(q);
    expect(statuses(q)).toBe('a:downloading b:downloading c:downloading d:queued e:queued');
    expect(selectToStart(q)).toEqual([]);
  });

  it('arranca en orden FIFO según queuedAt', () => {
    const q = [entry('late', 'queued', 50), entry('early', 'queued', 10), entry('mid', 'queued', 20), entry('x', 'downloading')];
    expect(selectToStart(q)).toEqual(['early', 'mid']);
  });

  it('assembling también ocupa cupo', () => {
    const q = [entry('a', 'assembling'), entry('b', 'downloading'), entry('c', 'downloading'), entry('d', 'queued')];
    expect(freeSlots(q)).toBe(0);
    expect(selectToStart(q)).toEqual([]);
  });

  it('pausar una activa libera cupo y la pausada no ocupa', () => {
    let q = pump(['a', 'b', 'c', 'd'].map((id) => entry(id, 'queued')));
    q = set(q, 'a', 'paused');
    expect(freeSlots(q)).toBe(1);
    q = pump(q);
    expect(statuses(q)).toBe('a:paused b:downloading c:downloading d:downloading');
  });

  it('reanudar sin cupo encola al final; con cupo arranca', () => {
    let q = pump(['a', 'b', 'c', 'd'].map((id) => entry(id, 'queued')));
    q = set(q, 'a', 'paused');
    q = pump(q); // d toma el cupo
    q = set(q, 'a', 'queued', clock++); // reanudar
    q = pump(q);
    expect(statuses(q)).toBe('a:queued b:downloading c:downloading d:downloading');
    expect(queuePositions(q).get('a')).toBe(1);
    q = set(q, 'b', 'completed');
    q = pump(q);
    expect(statuses(q)).toBe('a:downloading b:completed c:downloading d:downloading');
  });

  it('cancelar una en cola la quita de la cola y de las posiciones', () => {
    let q = pump(['a', 'b', 'c', 'd', 'e'].map((id) => entry(id, 'queued')));
    expect(Array.from(queuePositions(q).entries())).toEqual([['d', 1], ['e', 2]]);
    q = set(q, 'd', 'cancelled');
    expect(Array.from(queuePositions(q).entries())).toEqual([['e', 1]]);
    q = set(q, 'a', 'error');
    q = pump(q);
    expect(statuses(q)).toBe('a:error b:downloading c:downloading d:cancelled e:downloading');
  });

  it('promueve automáticamente al terminar, fallar o cancelar una activa', () => {
    let q = pump(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => entry(id, 'queued')));
    q = pump(set(q, 'a', 'completed'));
    expect(q.find((e) => e.id === 'd')?.status).toBe('downloading');
    q = pump(set(q, 'b', 'error'));
    expect(q.find((e) => e.id === 'e')?.status).toBe('downloading');
    q = pump(set(q, 'c', 'cancelled'));
    expect(q.find((e) => e.id === 'f')?.status).toBe('downloading');
  });

  it('clasifica estados', () => {
    expect(isFinished('completed') && isFinished('error') && isFinished('cancelled')).toBe(true);
    expect(isFinished('paused') || isFinished('queued') || isFinished('downloading')).toBe(false);
    expect(isCancellable('queued') && isCancellable('paused') && isCancellable('downloading')).toBe(true);
    expect(isCancellable('completed')).toBe(false);
  });
});
