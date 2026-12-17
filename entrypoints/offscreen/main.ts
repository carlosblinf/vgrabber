/**
 * Offscreen document: descarga y ensambla (HLS y directos por rangos). Necesita DOM/Blob, que el
 * service worker no tiene de forma fiable. Se comunica con el background solo por mensajes.
 */
import { DirectDownloadError, downloadDirect, probeRanges, verifyFreshUrl } from '@/src/lib/direct-download';
import { PauseGate, RETRY_RETENTION_MS } from '@/src/lib/engine-utils';
import { downloadHls, isAbortError } from '@/src/lib/hls-download';
import { handleOffscreenMessage, type JobPhase, type ProtocolJob } from '@/src/lib/offscreen-protocol';
import type { HlsProgressInfo, Message, OffscreenMessage } from '@/src/lib/types';

interface Job extends ProtocolJob {
  controller: AbortController;
  gate: PauseGate;
  phase: JobPhase;
  /** URL en uso (puede cambiar al reintentar con una URL fresca). */
  url: string;
  /** Trozos ya bajados de una descarga directa (se conservan si falla de forma reintentable). */
  completed: Map<number, Uint8Array>;
  total?: number;
  contentType?: string | null;
  retention?: ReturnType<typeof setTimeout>;
}

const jobs = new Map<string, Job>();
const objectUrls = new Map<string, string>();

function send(msg: Message): void {
  chrome.runtime.sendMessage(msg).catch(() => undefined);
}

/** Libera un job conservado (cancelación o fin de la retención). */
function releaseRetained(id: string, notify: boolean): void {
  const job = jobs.get(id);
  if (!job || job.phase !== 'retained') return;
  clearTimeout(job.retention);
  job.completed.clear();
  jobs.delete(id);
  if (notify) send({ type: 'engineReleased', id });
}

function newJob(id: string, url: string): Job {
  const job: Job = {
    controller: new AbortController(),
    gate: new PauseGate(),
    phase: 'running',
    url,
    completed: new Map(),
    cancel: () => {
      if (job.phase === 'retained') releaseRetained(id, false);
      else job.controller.abort();
    },
  };
  return job;
}

async function run(id: string, kind: 'hls' | 'direct', url: string, audioUrl: string | undefined, retained?: Job): Promise<void> {
  const job = retained ?? newJob(id, url);
  if (retained) {
    // Reintento: se reutilizan los trozos, con señal y compuerta nuevas.
    clearTimeout(retained.retention);
    retained.controller = new AbortController();
    retained.gate = new PauseGate();
    retained.phase = 'running';
  } else {
    jobs.set(id, job);
  }
  const { controller, gate } = job;
  let lastSent = 0;
  const onProgress = (p: HlsProgressInfo): void => {
    if (p.phase === 'assembling') job.phase = 'assembling';
    const now = Date.now();
    // Limita la frecuencia de eventos, salvo el cambio de fase.
    if (now - lastSent < 250 && p.phase === 'downloading') return;
    lastSent = now;
    send({ type: 'engineProgress', id, ...p });
  };
  let keep = false;
  try {
    if (kind === 'hls') {
      const result = await downloadHls({ variantUrl: url, audioUrl: audioUrl ?? null, signal: controller.signal, gate, onProgress });
      const objectUrl = URL.createObjectURL(result.blob);
      objectUrls.set(id, objectUrl);
      send({ type: 'engineFinished', id, objectUrl, ext: result.ext, ...(result.warning ? { warning: result.warning } : {}) });
    } else {
      if (job.total === undefined) {
        const probe = await probeRanges(url, { signal: controller.signal });
        if (!probe) {
          // Sin rangos / tamaño desconocido: el background usa una sola conexión (chrome.downloads).
          send({ type: 'directFallback', id });
          return;
        }
        job.total = probe.total;
        job.contentType = probe.contentType;
      } else if (url !== job.url) {
        // URL nueva con trozos conservados: solo se continúa si es el mismo archivo (mismo tamaño total).
        // Fallo pasajero -> error reintentable que conserva los trozos y la URL anterior (job.url no cambia).
        const probe = await verifyFreshUrl(url, job.total, { signal: controller.signal });
        job.contentType = probe.contentType;
      }
      job.url = url;
      const blob = await downloadDirect({
        url,
        total: job.total,
        contentType: job.contentType ?? null,
        signal: controller.signal,
        gate,
        completed: job.completed,
        onProgress,
        onDiagnostic: (line) => console.warn(line),
        onThreadsLowered: (n) => console.warn(`[video-grabber] el servidor rechazó peticiones: hilos reducidos a ${n}`),
      });
      const objectUrl = URL.createObjectURL(blob);
      objectUrls.set(id, objectUrl);
      send({ type: 'engineFinished', id, objectUrl });
    }
  } catch (e) {
    const cancelled = isAbortError(e) || controller.signal.aborted;
    const retryable = !cancelled && kind === 'direct' && e instanceof DirectDownloadError && e.retryable;
    if (retryable) {
      // Se conservan los trozos ya bajados para poder reintentar sin repetirlos.
      keep = true;
      job.phase = 'retained';
      job.retention = setTimeout(() => releaseRetained(id, true), RETRY_RETENTION_MS);
    }
    send({ type: 'engineFailed', id, error: e instanceof Error ? e.message : 'Error desconocido', cancelled, ...(retryable ? { retryable: true } : {}) });
  } finally {
    if (!keep) {
      job.completed.clear();
      jobs.delete(id);
    }
  }
}

function startJob(msg: Extract<OffscreenMessage, { type: 'start' }>): { resumed: boolean } {
  const existing = jobs.get(msg.id);
  if (existing?.phase === 'retained') {
    void run(msg.id, msg.kind, msg.url, msg.audioUrl, existing);
    return { resumed: true };
  }
  if (existing) return { resumed: true }; // ya en marcha: el mensaje es un duplicado
  void run(msg.id, msg.kind, msg.url, msg.audioUrl);
  return { resumed: false };
}

function isOffscreenMessage(raw: unknown): raw is OffscreenMessage {
  return typeof raw === 'object' && raw !== null && (raw as { target?: unknown }).target === 'offscreen';
}

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!isOffscreenMessage(raw)) return false;
  sendResponse(
    handleOffscreenMessage(raw, {
      jobs,
      objectUrls,
      start: startJob,
      revokeObjectUrl: (url) => URL.revokeObjectURL(url),
    }),
  );
  return false;
});
