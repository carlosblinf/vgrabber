import { useEffect, useRef, useState } from 'react';
import { formatDuration, formatSize, formatSpeed } from '@/src/lib/format';
import { defaultDirectBase, defaultHlsBase, directExtension, suggestFilename } from '@/src/lib/filename';
import { loadDrafts, pruneDrafts, saveDrafts, type NameDrafts } from '@/src/lib/name-drafts';
import { DASH_UNSUPPORTED_ERROR } from '@/src/lib/hls';
import { isRestrictedUrl } from '@/src/lib/restricted-sites';
import { isStrongSource } from '@/src/lib/player-title';
import { isCancellable, isFinished, queuePositions } from '@/src/lib/queue';
import type {
  BroadcastMessage,
  DownloadState,
  GetDownloadsResponse,
  GetMediaResponse,
  MediaItem,
  Message,
  PageTitleInfo,
  SimpleResponse,
  StartDownloadResponse,
} from '@/src/lib/types';

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

const STATUS_LABEL: Record<DownloadState['status'], string> = {
  queued: 'En cola',
  downloading: 'Descargando',
  paused: 'Pausada',
  assembling: 'Ensamblando',
  completed: 'Completada',
  error: 'Error',
  cancelled: 'Cancelada',
};

type IconName = 'pause' | 'play' | 'cancel' | 'trash' | 'close' | 'edit';

function Icon({ name }: { name: IconName }) {
  const common = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': true } as const;
  switch (name) {
    case 'pause':
      return <svg {...common}><rect x="3.5" y="2.5" width="3" height="11" rx="0.8" /><rect x="9.5" y="2.5" width="3" height="11" rx="0.8" /></svg>;
    case 'play':
      return <svg {...common}><path d="M4.5 2.5v11l9-5.5z" /></svg>;
    case 'cancel':
    case 'close':
      return <svg {...common}><path d="M3.7 2.3 8 6.6l4.3-4.3 1.4 1.4L9.4 8l4.3 4.3-1.4 1.4L8 9.4l-4.3 4.3-1.4-1.4L6.6 8 2.3 3.7z" /></svg>;
    case 'edit':
      return <svg {...common}><path d="M11.8 1.6a1.6 1.6 0 0 1 2.3 0l.3.3a1.6 1.6 0 0 1 0 2.3L5.7 12.9l-3.6.9.9-3.6zM3.6 11.4l-.4 1.4 1.4-.4 7.6-7.6-1-1z" /></svg>;
    case 'trash':
      return <svg {...common}><path d="M6 1.5h4l.5 1H14v1.5H2V2.5h3.5zM3.5 5h9l-.7 9H4.2z" /></svg>;
  }
}

function IconButton({ icon, title, onClick, disabled }: { icon: IconName; title: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button className="icon-btn" title={title} aria-label={title} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  );
}

interface RowHandlers {
  onCancel: (id: string) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onRemove: (id: string) => void;
}

function progressPercent(d: DownloadState): number {
  if (d.status === 'completed') return 100;
  if (d.bytesTotal && d.bytesTotal > 0) return Math.min(100, Math.floor((d.bytes / d.bytesTotal) * 100));
  if (d.segmentsTotal > 0) return Math.floor((d.segmentsDone / d.segmentsTotal) * 100);
  return 0;
}

function DownloadRow({ d, position, ...h }: { d: DownloadState; position: number | undefined } & RowHandlers) {
  const shown = progressPercent(d);
  const showBar = d.status === 'downloading' || d.status === 'assembling' || d.status === 'paused' || d.status === 'completed';
  let detail = '';
  if (d.status === 'queued') detail = position ? ` · #${position}` : '';
  else if (d.status === 'downloading') {
    const size = d.bytesTotal ? `${formatSize(d.bytes)} / ${formatSize(d.bytesTotal)}` : formatSize(d.bytes);
    const units = d.kind === 'hls' && d.segmentsTotal > 0 ? ` · ${d.segmentsDone}/${d.segmentsTotal} seg` : '';
    detail = d.segmentsTotal > 0 || d.bytes > 0 ? ` · ${shown}%${units} · ${size} · ${formatSpeed(d.speed)}` : '';
  } else if (d.status === 'paused') detail = d.segmentsTotal > 0 || d.bytes > 0 ? ` · ${shown}% · ${formatSize(d.bytes)}` : '';
  else if (d.status === 'assembling') detail = ' (puede tardar)';
  else if (d.status === 'completed') detail = ` · ${formatSize(d.bytes)}`;
  const label = d.filename ?? d.title;
  return (
    <li className="download">
      <div className="info">
        <span className="name" title={label}>{label}</span>
        <span className={`status ${d.status}`}>{STATUS_LABEL[d.status]}{detail}</span>
        {showBar && (
          <div className="bar" role="progressbar" aria-valuenow={shown} aria-valuemin={0} aria-valuemax={100}>
            <div className={`fill${d.status === 'paused' ? ' paused' : ''}`} style={{ width: `${shown}%` }} />
          </div>
        )}
        {d.error && <span className="error-text">{d.error}</span>}
        {d.warning && <span className="warn-text">{d.warning}</span>}
      </div>
      <div className="row-actions">
        {d.status === 'downloading' && <IconButton icon="pause" title="Pausar" onClick={() => h.onPause(d.id)} />}
        {d.status === 'paused' && <IconButton icon="play" title="Reanudar" onClick={() => h.onResume(d.id)} />}
        {d.status === 'error' && d.retryable && (
          <button className="retry-btn" title="Reintentar: solo se piden los trozos que faltan" onClick={() => h.onRetry(d.id)}>Reintentar</button>
        )}
        {isCancellable(d.status) && <IconButton icon="cancel" title="Cancelar" onClick={() => h.onCancel(d.id)} />}
        {isFinished(d.status) && <IconButton icon="close" title="Quitar de la lista" onClick={() => h.onRemove(d.id)} disabled={!!d.objectUrl} />}
      </div>
    </li>
  );
}

interface NameEdit {
  /** Borrador del usuario; undefined = sin editar (se usa el nombre por defecto). */
  draft: string | undefined;
  onDraft: (mediaId: string, value: string) => void;
}

/**
 * Estado de plegado del campo de nombre. Por defecto plegado; si ya hay un borrador (nombre editado)
 * se muestra desplegado para que el nombre personalizado no pase desapercibido.
 */
function useNameToggle(edit: NameEdit): { open: boolean; toggle: () => void; edited: boolean } {
  const [manual, setManual] = useState<boolean | null>(null);
  const edited = edit.draft !== undefined;
  const open = manual ?? edited;
  return { open, edited, toggle: () => setManual(!open) };
}

/** Botón de lápiz que despliega/pliega el campo de nombre; resaltado si el nombre fue editado. */
function EditToggle({ toggle }: { toggle: { open: boolean; toggle: () => void; edited: boolean } }) {
  return (
    <button
      className={`icon-btn edit-toggle${toggle.edited ? ' active' : ''}`}
      title={toggle.edited ? 'Editar nombre (personalizado)' : 'Editar nombre'}
      aria-label="Editar nombre"
      aria-expanded={toggle.open}
      onClick={toggle.toggle}
    >
      <Icon name="edit" />
    </button>
  );
}

/** Campo del nombre (sin extensión) con la extensión fija al lado. Enter no inicia la descarga. */
function NameField({ mediaId, defaultName, ext, edit }: { mediaId: string; defaultName: string; ext: string; edit: NameEdit }) {
  return (
    <div className="name-edit">
      <input
        type="text"
        value={edit.draft ?? defaultName}
        placeholder={defaultName}
        aria-label="Nombre del archivo"
        title={edit.draft ?? defaultName}
        spellCheck={false}
        onChange={(e) => edit.onDraft(mediaId, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
        }}
      />
      <span className="ext">.{ext}</span>
    </div>
  );
}

interface TitleProps {
  /** Título detectado del player (o el de la pestaña al detectar el medio). */
  title: string;
  /** El título viene de una fuente fiable (selector/player): tiene prioridad sobre el nombre de la URL. */
  strong: boolean;
}

function DirectRow({ item, edit, title, strong, onStart }: { item: MediaItem; edit: NameEdit; onStart: (item: MediaItem, baseName: string) => void } & TitleProps) {
  const downloadable = item.kind === 'direct';
  const defaultName = defaultDirectBase(item.url, title, strong);
  const toggle = useNameToggle(edit);
  return (
    <li>
      <div className="info">
        <span className={`badge ${item.kind}`}>{item.kind.toUpperCase()}</span>
        <span className="name" title={item.url}>{suggestFilename(item.url, title, item.contentType)}</span>
        <span className="meta">
          {host(item.url)}{item.kind === 'direct' ? ` · ${formatSize(item.size)}` : item.kind === 'hls' ? ' · analizando...' : ''}
        </span>
        {item.kind === 'dash' && <span className="warn-text">No soportado aún</span>}
      </div>
      {downloadable && (
        <div className="actions">
          <div className="action-row">
            <button onClick={() => onStart(item, edit.draft ?? defaultName)}>Descargar</button>
            <EditToggle toggle={toggle} />
          </div>
        </div>
      )}
      {downloadable && toggle.open && <NameField mediaId={item.url} defaultName={defaultName} ext={directExtension(item.url, item.contentType)} edit={edit} />}
    </li>
  );
}

function HlsRow({ item, edit, title, strong, onStart }: { item: MediaItem; edit: NameEdit; onStart: (item: MediaItem, variantUrl: string, baseName: string) => void } & TitleProps) {
  const hls = item.hls;
  const [selected, setSelected] = useState(hls?.variants[0]?.url ?? item.url);
  const variant = hls?.variants.find((v) => v.url === selected);
  const duration = formatDuration(hls?.durationSec);
  const isMaster = hls?.role === 'master';
  const defaultName = defaultHlsBase(title, variant?.label ?? '');
  const toggle = useNameToggle(edit);
  const meta = [host(item.url), duration, !isMaster ? '' : `${hls?.variants.length ?? 0} calidades`].filter(Boolean).join(' · ');
  return (
    <li>
      <div className="info">
        <span className="badge hls">HLS</span>
        <span className="name" title={title || item.url}>{title || `${defaultDirectBase(item.url)}.m3u8`}</span>
        <span className="meta">{meta}</span>
        {hls?.error && <span className="error-text">{hls.error}</span>}
        {variant?.audioUrl && variant.audioLabel && <span className="meta">Audio: {variant.audioLabel}</span>}
      </div>
      {hls && !hls.error && (
        <div className="actions">
          {isMaster && (
            <select value={selected} onChange={(e) => setSelected(e.target.value)} aria-label="Calidad">
              {hls.variants.map((v) => (
                <option key={v.url} value={v.url}>
                  {v.label}{v.bandwidth ? ` · ${(v.bandwidth / 1_000_000).toFixed(1)} Mbps` : ''}
                </option>
              ))}
            </select>
          )}
          <div className="action-row">
            <button onClick={() => onStart(item, selected, edit.draft ?? defaultName)}>Descargar</button>
            <EditToggle toggle={toggle} />
          </div>
        </div>
      )}
      {hls && !hls.error && toggle.open && <NameField mediaId={item.url} defaultName={defaultName} ext="mp4" edit={edit} />}
    </li>
  );
}

export function App() {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [downloads, setDownloads] = useState<DownloadState[]>([]);
  const [blobDetected, setBlobDetected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<NameDrafts>({});
  const [pageTitle, setPageTitle] = useState<PageTitleInfo | null>(null);
  const [restricted, setRestricted] = useState(false);
  const tabIdRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const mediaMsg: Message = { type: 'getMedia' };
    chrome.runtime.sendMessage(mediaMsg).then(async (res: GetMediaResponse) => {
      setItems(res.items);
      setBlobDetected(res.blobDetected);
      setPageTitle(res.pageTitle);
      if (res.tabId !== null) tabIdRef.current = res.tabId;
      // Borradores de nombre: se recuperan los de entradas que siguen detectadas y se descartan el resto.
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.url && isRestrictedUrl(tab.url)) setRestricted(true);
        if (tab?.id !== undefined) {
          tabIdRef.current = tab.id;
          const stored = await loadDrafts(tab.id);
          const kept = pruneDrafts(stored, res.items.map((i) => i.url));
          if (Object.keys(kept).length !== Object.keys(stored).length) await saveDrafts(tab.id, kept);
          setDrafts(kept);
        }
      } catch {
        /* sin borradores: se usan los nombres por defecto */
      }
      setLoading(false);
    }).catch(() => {
      setError('No se pudo obtener la lista de medios.');
      setLoading(false);
    });
    const dlMsg: Message = { type: 'getDownloads' };
    chrome.runtime.sendMessage(dlMsg).then((res: GetDownloadsResponse) => setDownloads(res.downloads)).catch(() => undefined);

    const listener = (raw: unknown): void => {
      const msg = raw as Partial<BroadcastMessage> | null;
      if (msg?.type === 'pageTitleUpdate' && msg.pageTitle) {
        // Nuevo episodio: los nombres sin editar se recalculan al renderizar; los borradores no se tocan.
        if (msg.tabId === tabIdRef.current) setPageTitle(msg.pageTitle);
        return;
      }
      if (msg?.type === 'downloadsRemoved' && Array.isArray(msg.ids)) {
        const removed = new Set(msg.ids);
        setDownloads((prev) => prev.filter((d) => !removed.has(d.id)));
        return;
      }
      if (msg?.type !== 'downloadUpdate' || !msg.download) return;
      const updated = msg.download;
      setDownloads((prev) => {
        const exists = prev.some((d) => d.id === updated.id);
        return exists ? prev.map((d) => (d.id === updated.id ? updated : d)) : [updated, ...prev];
      });
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  function setDraft(mediaId: string, value: string): void {
    setDrafts((prev) => {
      const next = { ...prev, [mediaId]: value };
      if (tabIdRef.current !== undefined) void saveDrafts(tabIdRef.current, next).catch(() => undefined);
      return next;
    });
  }

  function dropDraft(mediaId: string): void {
    setDrafts((prev) => {
      if (!(mediaId in prev)) return prev;
      const { [mediaId]: _removed, ...rest } = prev;
      if (tabIdRef.current !== undefined) void saveDrafts(tabIdRef.current, rest).catch(() => undefined);
      return rest;
    });
  }

  async function download(item: MediaItem, baseName: string): Promise<void> {
    setError(null);
    if (item.kind === 'dash') {
      setError(DASH_UNSUPPORTED_ERROR);
      return;
    }
    const msg: Message = {
      type: 'startDirectDownload',
      mediaId: item.url,
      url: item.url,
      baseName,
    };
    try {
      const res: StartDownloadResponse = await chrome.runtime.sendMessage(msg);
      if (!res.ok) setError(res.error);
      else dropDraft(item.url);
    } catch {
      setError('Falló la descarga.');
    }
  }

  async function startHls(item: MediaItem, variantUrl: string, baseName: string): Promise<void> {
    setError(null);
    const msg: Message = { type: 'startHlsDownload', mediaId: item.url, variantUrl, baseName };
    try {
      const res: StartDownloadResponse = await chrome.runtime.sendMessage(msg);
      if (!res.ok) setError(res.error);
      else dropDraft(item.url);
    } catch {
      setError('No se pudo iniciar la descarga.');
    }
  }

  async function send(msg: Message): Promise<void> {
    try {
      const res: SimpleResponse | undefined = await chrome.runtime.sendMessage(msg);
      if (res && !res.ok) setError(res.error);
    } catch {
      /* el background no respondió; el estado se refresca por difusión */
    }
  }

  const queued = downloads.filter((d) => d.status === 'queued');
  const positions = queuePositions(queued);
  const hasFinished = downloads.some((d) => isFinished(d.status) && !d.objectUrl);

  async function clearFinished(ids?: string[]): Promise<void> {
    await send({ type: 'clearFinished', ...(ids ? { ids } : {}) });
    // Optimista: la difusión del background confirma lo mismo.
    setDownloads((prev) => prev.filter((d) => !(isFinished(d.status) && !d.objectUrl && (!ids || ids.includes(d.id)))));
  }

  const titleFor = (item: MediaItem): TitleProps => ({
    title: pageTitle?.title || item.pageTitle,
    strong: pageTitle !== null && isStrongSource(pageTitle.source),
  });

  return (
    <main className="app">
      <h1>Video Grabber</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {loading ? (
        <p className="muted">Cargando...</p>
      ) : restricted ? (
        <p className="muted restricted-notice" role="status">
          Video Grabber no detecta descargas en este sitio porque sus términos de uso las prohíben.
        </p>
      ) : items.length === 0 ? (
        <p className="muted">No se detectaron videos en esta pestaña</p>
      ) : (
        <ul>
          {items.map((item) =>
            item.kind === 'hls' && item.hls ? (
              <HlsRow key={item.url} item={item} {...titleFor(item)} edit={{ draft: drafts[item.url], onDraft: setDraft }} onStart={(i, v, n) => void startHls(i, v, n)} />
            ) : (
              <DirectRow key={item.url} item={item} {...titleFor(item)} edit={{ draft: drafts[item.url], onDraft: setDraft }} onStart={(i, n) => void download(i, n)} />
            ),
          )}
        </ul>
      )}
      {downloads.length > 0 && (
        <section>
          <div className="section-head">
            <h2>Descargas</h2>
            <IconButton icon="trash" title="Limpiar descargas completadas, canceladas y con error" onClick={() => void clearFinished()} disabled={!hasFinished} />
          </div>
          <ul>
            {downloads.map((d) => (
              <DownloadRow
                key={d.id}
                d={d}
                position={positions.get(d.id)}
                onCancel={(id) => void send({ type: 'cancelDownload', id })}
                onPause={(id) => void send({ type: 'pauseDownload', id })}
                onResume={(id) => void send({ type: 'resumeDownload', id })}
                onRetry={(id) => void send({ type: 'retryDownload', id })}
                onRemove={(id) => void clearFinished([id])}
              />
            ))}
          </ul>
        </section>
      )}
      {blobDetected && !restricted && <p className="muted">Se detectó video blob/MSE: necesita análisis de red.</p>}
    </main>
  );
}
