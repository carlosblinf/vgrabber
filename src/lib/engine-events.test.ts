import { describe, expect, it } from 'vitest';
import { decideEngineEvent, decideRetry, shouldIgnoreEngineEvent } from './engine-events';
import type { DownloadStatus } from './types';

const st = (status: DownloadStatus) => ({ status });

describe('decideEngineEvent', () => {
  it('los eventos normales se aplican mientras la descarga sigue abierta', () => {
    for (const s of ['queued', 'downloading', 'assembling', 'paused'] as const) {
      for (const t of ['engineProgress', 'engineFinished', 'engineFailed'] as const) expect(decideEngineEvent(st(s), t)).toBe('apply');
    }
  });

  it('watchdog -> error y luego engineFailed{cancelled} NO cambia el estado', () => {
    // El watchdog dejó la descarga en "error"; el cancel posterior hace que el offscreen emita engineFailed.
    expect(shouldIgnoreEngineEvent(st('error'), 'engineFailed')).toBe(true);
  });

  it('engineFinished tardío tras cancelar o error no resucita la descarga y pide revocar', () => {
    expect(decideEngineEvent(st('cancelled'), 'engineFinished')).toBe('ignore-and-revoke');
    expect(decideEngineEvent(st('error'), 'engineFinished')).toBe('ignore-and-revoke');
    expect(decideEngineEvent(undefined, 'engineFinished')).toBe('ignore-and-revoke');
  });

  it('un engineFinished duplicado sobre una descarga completada se ignora sin revocar', () => {
    expect(decideEngineEvent(st('completed'), 'engineFinished')).toBe('ignore');
  });

  it('engineProgress y engineFailed de descargas cerradas o inexistentes se ignoran', () => {
    for (const s of ['completed', 'cancelled', 'error'] as const) {
      expect(shouldIgnoreEngineEvent(st(s), 'engineProgress')).toBe(true);
      expect(shouldIgnoreEngineEvent(st(s), 'engineFailed')).toBe(true);
    }
    expect(shouldIgnoreEngineEvent(undefined, 'engineProgress')).toBe(true);
    expect(shouldIgnoreEngineEvent(undefined, 'engineFailed')).toBe(true);
  });
});

describe('decideRetry', () => {
  it('encola un error reintentable', () => expect(decideRetry({ status: 'error', retryable: true })).toBe('enqueue'));
  it('doble clic: ya en cola por un reintento previo es idempotente', () => expect(decideRetry({ status: 'queued', retryable: true })).toBe('already-queued'));
  it('rechaza lo demás', () => {
    expect(decideRetry({ status: 'error', retryable: false })).toBe('not-retryable');
    expect(decideRetry({ status: 'queued' })).toBe('not-retryable');
    expect(decideRetry({ status: 'downloading', retryable: true })).toBe('not-retryable');
    expect(decideRetry(undefined)).toBe('not-retryable');
  });
});
