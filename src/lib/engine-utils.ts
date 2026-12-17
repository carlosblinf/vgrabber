/**
 * Utilidades compartidas por los motores de descarga (HLS y directo por rangos):
 * errores de cancelación, espera abortable, compuerta de pausa y medidor de velocidad.
 */

/** Tiempo máximo de una petición completa (cabeceras + cuerpo) antes de darla por colgada. */
export const REQUEST_TIMEOUT_MS = 90_000;
/** Tiempo que el offscreen conserva los trozos de una descarga directa fallida y reintentable. */
export const RETRY_RETENTION_MS = 10 * 60_000;

/** La petición no terminó a tiempo: es un fallo reintentable (no una cancelación). */
export class RequestTimeoutError extends Error {
  constructor(ms: number) {
    super(`tiempo de espera agotado (${Math.round(ms / 1000)} s)`);
    this.name = 'TimeoutError';
  }
}

export function abortError(): Error {
  const e = new Error('Descarga cancelada');
  e.name = 'AbortError';
  return e;
}

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

/**
 * Ejecuta `fn` con una señal propia que se aborta al cancelar `signal` o al pasar `timeoutMs`.
 * El temporizador cubre toda la petición (incluida la lectura del cuerpo). Si `fn` ignora la señal,
 * igualmente se rechaza al vencer el plazo. Cancelar lanza AbortError; vencer, RequestTimeoutError.
 */
export async function withRequestTimeout<T>(signal: AbortSignal, fn: (s: AbortSignal) => Promise<T>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  if (signal.aborted) throw abortError();
  const ctl = new AbortController();
  let timedOut = false;
  const onAbort = (): void => ctl.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
      reject(new RequestTimeoutError(timeoutMs));
    }, timeoutMs);
    ctl.signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
  interrupted.catch(() => undefined); // evita "unhandled rejection" si fn termina antes
  try {
    return await Promise.race([fn(ctl.signal), interrupted]);
  } catch (e) {
    if (signal.aborted) throw abortError();
    if (timedOut) throw new RequestTimeoutError(timeoutMs);
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Compuerta de pausa: los workers llaman a `wait()` ANTES de tomar el siguiente trozo/segmento.
 * Pausar = dejar de tomar trabajo nuevo; lo que ya está en vuelo termina y se conserva.
 */
export class PauseGate {
  private isPaused = false;
  private waiters: { resolve: () => void; reject: (e: Error) => void; cleanup: () => void }[] = [];

  get paused(): boolean {
    return this.isPaused;
  }

  pause(): void {
    this.isPaused = true;
  }

  resume(): void {
    this.isPaused = false;
    const pending = this.waiters;
    this.waiters = [];
    for (const w of pending) {
      w.cleanup();
      w.resolve();
    }
  }

  /** Resuelve de inmediato si no está en pausa; si no, espera a `resume()`. Rechaza si se aborta. */
  wait(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    if (!this.isPaused) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        reject(abortError());
      };
      const waiter = {
        resolve,
        reject,
        cleanup: () => signal.removeEventListener('abort', onAbort),
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.push(waiter);
    });
  }
}

/** Velocidad media (bytes/s) sobre una ventana deslizante; 0 en pausa. */
export class SpeedMeter {
  private samples: { t: number; b: number }[] = [];

  constructor(private readonly windowMs = 4000) {}

  sample(totalBytes: number, paused = false, now = Date.now()): number {
    if (paused) {
      this.samples = [];
      return 0;
    }
    this.samples.push({ t: now, b: totalBytes });
    while (this.samples.length > 1 && now - (this.samples[0]?.t ?? now) > this.windowMs) this.samples.shift();
    const first = this.samples[0];
    const dt = first ? (now - first.t) / 1000 : 0;
    return first && dt > 0 ? (totalBytes - first.b) / dt : 0;
  }
}
