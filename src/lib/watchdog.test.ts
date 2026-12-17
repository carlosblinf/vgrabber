import { describe, expect, it } from 'vitest';
import { STALL_THRESHOLD_MS, findStalled, splitStalled } from './watchdog';
import type { DownloadState } from './types';

const d = (id: string, extra: Partial<DownloadState> = {}): Pick<DownloadState, 'id' | 'status' | 'mode' | 'engineLive' | 'lastProgressAt' | 'startedAt'> => ({
  id,
  status: 'downloading',
  engineLive: true,
  startedAt: 0,
  lastProgressAt: 0,
  ...extra,
});

describe('findStalled', () => {
  const now = 1_000_000;
  it('marca la que lleva más del umbral sin progreso', () => {
    expect(findStalled([d('a', { lastProgressAt: now - STALL_THRESHOLD_MS - 1 })], now)).toEqual(['a']);
  });
  it('no marca la que progresó hace poco (el límite exacto no cuenta)', () => {
    expect(findStalled([d('a', { lastProgressAt: now - STALL_THRESHOLD_MS }), d('b', { lastProgressAt: now - 1000 })], now)).toEqual([]);
  });
  it('sin lastProgressAt usa startedAt', () => {
    expect(findStalled([d('a', { lastProgressAt: undefined, startedAt: now - STALL_THRESHOLD_MS - 5 })], now)).toEqual(['a']);
  });
  it('ignora pausadas, en cola, ensamblando, una conexión y sin motor', () => {
    const old = { lastProgressAt: 0 };
    expect(
      findStalled(
        [d('p', { status: 'paused', ...old }), d('q', { status: 'queued', ...old }), d('m', { status: 'assembling', ...old }), d('s', { mode: 'single', ...old }), d('n', { engineLive: false, ...old })],
        now,
      ),
    ).toEqual([]);
  });
  it('respeta un umbral personalizado', () => {
    expect(findStalled([d('a', { lastProgressAt: now - 11 })], now, 10)).toEqual(['a']);
  });
});

describe('splitStalled', () => {
  it('separa motor perdido de motor que no progresa', () => {
    expect(splitStalled(['a', 'b', 'c'], ['b', 'x'])).toEqual({ lost: ['a', 'c'], stuck: ['b'] });
  });
  it('sin offscreen todas están perdidas', () => {
    expect(splitStalled(['a'], [])).toEqual({ lost: ['a'], stuck: [] });
  });
});
