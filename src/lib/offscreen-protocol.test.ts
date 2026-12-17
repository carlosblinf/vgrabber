import { describe, expect, it, vi } from 'vitest';
import { handleOffscreenMessage, parseEngineResponse, type JobPhase, type ProtocolEnv, type ProtocolJob } from './offscreen-protocol';

function makeJob(phase: JobPhase = 'running') {
  const gate = { pause: vi.fn(), resume: vi.fn() };
  const cancel = vi.fn();
  const job: ProtocolJob = { phase, gate, cancel };
  return { job, gate, cancel };
}

function makeEnv(jobs: Record<string, ProtocolJob> = {}, urls: Record<string, string> = {}) {
  const env: ProtocolEnv = {
    jobs: new Map(Object.entries(jobs)),
    objectUrls: new Map(Object.entries(urls)),
    start: vi.fn(() => ({ resumed: false })),
    revokeObjectUrl: vi.fn(),
  };
  return env;
}

const msg = <T extends 'pause' | 'resume' | 'cancel' | 'revoke'>(type: T, id: string) => ({ target: 'offscreen' as const, type, id });

describe('handleOffscreenMessage', () => {
  it.each(['pause', 'resume', 'cancel'] as const)('%s de un id que no tiene responde unknown', (type) => {
    expect(handleOffscreenMessage(msg(type, 'ghost'), makeEnv())).toEqual({ ok: false, error: 'unknown' });
  });

  it('pause / resume / cancel de un job existente actúan y responden ok', () => {
    const a = makeJob();
    const env = makeEnv({ a: a.job });
    expect(handleOffscreenMessage(msg('pause', 'a'), env)).toEqual({ ok: true });
    expect(a.gate.pause).toHaveBeenCalledTimes(1);
    expect(handleOffscreenMessage(msg('resume', 'a'), env)).toEqual({ ok: true });
    expect(a.gate.resume).toHaveBeenCalledTimes(1);
    expect(handleOffscreenMessage(msg('cancel', 'a'), env)).toEqual({ ok: true });
    expect(a.cancel).toHaveBeenCalledTimes(1);
  });

  it('pausar mientras ensambla responde assembling y no pausa', () => {
    const a = makeJob('assembling');
    expect(handleOffscreenMessage(msg('pause', 'a'), makeEnv({ a: a.job }))).toEqual({ ok: false, error: 'assembling' });
    expect(a.gate.pause).not.toHaveBeenCalled();
  });

  it('cancelar un job conservado lo libera (delegado en cancel)', () => {
    const a = makeJob('retained');
    expect(handleOffscreenMessage(msg('cancel', 'a'), makeEnv({ a: a.job }))).toEqual({ ok: true });
    expect(a.cancel).toHaveBeenCalledTimes(1);
  });

  it('start delega en el entorno y devuelve resumed', () => {
    const env = makeEnv();
    vi.mocked(env.start).mockReturnValueOnce({ resumed: true });
    const m = { target: 'offscreen' as const, type: 'start' as const, id: 'a', kind: 'direct' as const, url: 'https://example.com/a.mp4' };
    expect(handleOffscreenMessage(m, env)).toEqual({ ok: true, resumed: true });
    expect(env.start).toHaveBeenCalledWith(m);
  });

  it('revoke libera la URL de objeto y es idempotente', () => {
    const env = makeEnv({}, { a: 'blob:x' });
    expect(handleOffscreenMessage(msg('revoke', 'a'), env)).toEqual({ ok: true });
    expect(env.revokeObjectUrl).toHaveBeenCalledWith('blob:x');
    expect(handleOffscreenMessage(msg('revoke', 'a'), env)).toEqual({ ok: true });
    expect(env.revokeObjectUrl).toHaveBeenCalledTimes(1);
  });

  it('listActive devuelve jobs (también los conservados) y URLs pendientes', () => {
    const env = makeEnv({ a: makeJob().job, r: makeJob('retained').job }, { u: 'blob:y' });
    expect(handleOffscreenMessage({ target: 'offscreen', type: 'listActive' }, env)).toEqual({ ok: true, ids: ['a', 'r', 'u'] });
  });
});

describe('parseEngineResponse', () => {
  it('interpreta ok, unknown y assembling', () => {
    expect(parseEngineResponse({ ok: true })).toEqual({ outcome: 'ok', resumed: false });
    expect(parseEngineResponse({ ok: true, resumed: true })).toEqual({ outcome: 'ok', resumed: true });
    expect(parseEngineResponse({ ok: false, error: 'unknown' }).outcome).toBe('unknown');
    expect(parseEngineResponse({ ok: false, error: 'assembling' }).outcome).toBe('assembling');
  });
  it('formas inesperadas cuentan como unknown (motor perdido)', () => {
    expect(parseEngineResponse(undefined).outcome).toBe('unknown');
    expect(parseEngineResponse(null).outcome).toBe('unknown');
    expect(parseEngineResponse({}).outcome).toBe('unknown');
  });
});
