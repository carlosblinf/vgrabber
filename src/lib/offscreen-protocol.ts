/**
 * Protocolo background -> offscreen (puro): decide la respuesta a cada mensaje a partir del mapa de
 * jobs. Los efectos (arrancar un motor, revocar una URL de objeto) los inyecta el offscreen.
 */
import type { OffscreenMessage } from './types';

/** Mensaje que ve la persona cuando el motor ya no tiene su descarga (el offscreen se reinició). */
export const ENGINE_LOST_MESSAGE = 'El motor de descarga se reinició; vuelve a descargar.';

/**
 * running: descargando (o en pausa); assembling: ya no se puede pausar; retained: falló de forma
 * reintentable y solo conserva los trozos ya bajados.
 */
export type JobPhase = 'running' | 'assembling' | 'retained';

export interface ProtocolJob {
  phase: JobPhase;
  gate: { pause(): void; resume(): void };
  /** Cancelar: aborta el motor, o libera los trozos si estaba conservado. */
  cancel(): void;
}

export type EngineResponse =
  | { ok: true; resumed?: boolean; ids?: string[] }
  | { ok: false; error: 'unknown' | 'assembling' };

export interface ProtocolEnv {
  jobs: Map<string, ProtocolJob>;
  objectUrls: Map<string, string>;
  /** Arranca el motor. `resumed`: había un job conservado y se reutilizan sus trozos. */
  start(msg: Extract<OffscreenMessage, { type: 'start' }>): { resumed: boolean };
  revokeObjectUrl(url: string): void;
}

export function handleOffscreenMessage(msg: OffscreenMessage, env: ProtocolEnv): EngineResponse {
  switch (msg.type) {
    case 'start':
      return { ok: true, ...env.start(msg) };
    case 'pause': {
      const job = env.jobs.get(msg.id);
      if (!job) return { ok: false, error: 'unknown' };
      if (job.phase === 'assembling') return { ok: false, error: 'assembling' };
      job.gate.pause();
      return { ok: true };
    }
    case 'resume': {
      const job = env.jobs.get(msg.id);
      if (!job) return { ok: false, error: 'unknown' };
      job.gate.resume();
      return { ok: true };
    }
    case 'cancel': {
      const job = env.jobs.get(msg.id);
      if (!job) return { ok: false, error: 'unknown' };
      job.cancel();
      return { ok: true };
    }
    case 'revoke': {
      const url = env.objectUrls.get(msg.id);
      if (url) env.revokeObjectUrl(url);
      env.objectUrls.delete(msg.id);
      return { ok: true };
    }
    case 'listActive':
      return { ok: true, ids: [...env.jobs.keys(), ...env.objectUrls.keys()] };
  }
}

export type EngineOutcome = 'ok' | 'unknown' | 'assembling';

/** Interpreta la respuesta cruda del offscreen. Cualquier forma inesperada se trata como `unknown`. */
export function parseEngineResponse(raw: unknown): { outcome: EngineOutcome; resumed: boolean } {
  if (typeof raw !== 'object' || raw === null) return { outcome: 'unknown', resumed: false };
  const r = raw as { ok?: unknown; error?: unknown; resumed?: unknown };
  if (r.ok === true) return { outcome: 'ok', resumed: r.resumed === true };
  return { outcome: r.error === 'assembling' ? 'assembling' : 'unknown', resumed: false };
}
