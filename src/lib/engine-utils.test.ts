import { afterEach, describe, expect, it, vi } from 'vitest';
import { REQUEST_TIMEOUT_MS, RequestTimeoutError, isAbortError, withRequestTimeout } from './engine-utils';

afterEach(() => vi.useRealTimers());

describe('withRequestTimeout', () => {
  it('devuelve el resultado y limpia el temporizador', async () => {
    vi.useFakeTimers();
    const res = await withRequestTimeout(new AbortController().signal, async () => 42);
    expect(res).toBe(42);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('vence el plazo aunque fn ignore la señal', async () => {
    vi.useFakeTimers();
    const p = withRequestTimeout(new AbortController().signal, () => new Promise<never>(() => undefined)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
    const err = await p;
    expect(err).toBeInstanceOf(RequestTimeoutError);
    expect(isAbortError(err)).toBe(false); // es un fallo reintentable, no una cancelación
  });

  it('aborta la señal que recibe fn al vencer', async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const p = withRequestTimeout(
      new AbortController().signal,
      (s) => {
        seen = s;
        return new Promise<never>(() => undefined);
      },
      1000,
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    await p;
    expect(seen?.aborted).toBe(true);
  });

  it('cancelar la señal externa lanza AbortError', async () => {
    vi.useFakeTimers();
    const ctl = new AbortController();
    const p = withRequestTimeout(ctl.signal, () => new Promise<never>(() => undefined)).catch((e: unknown) => e);
    ctl.abort();
    expect(isAbortError(await p)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('con la señal ya cancelada ni siquiera llama a fn', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const fn = vi.fn(async () => 1);
    await expect(withRequestTimeout(ctl.signal, fn)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fn).not.toHaveBeenCalled();
  });
});
