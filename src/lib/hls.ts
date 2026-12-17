/**
 * Parser HLS puro (sin red ni APIs de Chrome).
 * Soporta master playlists, media playlists VOD, fMP4 (EXT-X-MAP), BYTERANGE y AES-128.
 */
import type { HlsInfo, HlsVariantInfo } from './types';

export const DRM_ERROR = 'Contenido protegido, no soportado.';
export const LIVE_ERROR = 'Transmisión en vivo no soportada en esta fase.';
export const DASH_UNSUPPORTED_ERROR = 'No soportado aún: las descargas DASH llegarán en una fase siguiente.';

export type HlsErrorCode = 'protected' | 'live' | 'invalid';

export class HlsError extends Error {
  readonly code: HlsErrorCode;
  constructor(message: string, code: HlsErrorCode) {
    super(message);
    this.name = 'HlsError';
    this.code = code;
  }
}

export interface ByteRange {
  offset: number;
  length: number;
}

export interface HlsKey {
  method: 'AES-128';
  uri: string;
  /** IV de 16 bytes (explícito o derivado del media sequence). */
  iv: Uint8Array;
}

export interface HlsSegment {
  url: string;
  duration: number;
  sequence: number;
  byteRange: ByteRange | null;
  key: HlsKey | null;
}

export interface HlsInitSegment {
  url: string;
  byteRange: ByteRange | null;
  key: HlsKey | null;
}

export interface HlsVariant {
  url: string;
  bandwidth: number | null;
  resolution: { width: number; height: number } | null;
  codecs: string | null;
  audioGroup: string | null;
}

export interface HlsRendition {
  type: 'AUDIO' | 'SUBTITLES' | 'VIDEO' | 'CLOSED-CAPTIONS';
  groupId: string;
  name: string;
  language: string | null;
  url: string | null;
  isDefault: boolean;
  autoselect: boolean;
}

export interface MasterPlaylist {
  type: 'master';
  variants: HlsVariant[];
  renditions: HlsRendition[];
}

export interface MediaPlaylist {
  type: 'media';
  segments: HlsSegment[];
  initSegment: HlsInitSegment | null;
  mediaSequence: number;
  targetDuration: number | null;
  /** Suma de EXTINF, en segundos. */
  totalDuration: number;
  isFmp4: boolean;
}

export type HlsPlaylist = MasterPlaylist | MediaPlaylist;

/** "KEY=VAL,KEY2="a,b"" -> { KEY: 'VAL', KEY2: 'a,b' } */
export function parseAttributes(input: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z0-9-]+)=("[^"]*"|[^,]*)/g;
  for (const m of input.matchAll(re)) {
    const name = m[1];
    const raw = m[2];
    if (name === undefined || raw === undefined) continue;
    out[name.toUpperCase()] = raw.startsWith('"') ? raw.slice(1, -1) : raw;
  }
  return out;
}

function resolve(ref: string, base: string): string {
  try {
    return new URL(ref, base).toString();
  } catch {
    throw new HlsError(`URL inválida en la playlist`, 'invalid');
  }
}

function splitLines(text: string): string[] {
  return text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');
}

export function isHlsText(text: string): boolean {
  return text.replace(/^﻿/, '').trimStart().startsWith('#EXTM3U');
}

export function isMasterPlaylist(text: string): boolean {
  return text.includes('#EXT-X-STREAM-INF');
}

function parseResolution(value: string | undefined): { width: number; height: number } | null {
  const m = value ? /^(\d+)x(\d+)$/i.exec(value) : null;
  if (!m) return null;
  return { width: Number(m[1]), height: Number(m[2]) };
}

export function parseMasterPlaylist(text: string, baseUrl: string): MasterPlaylist {
  if (!isHlsText(text)) throw new HlsError('No es una playlist HLS válida.', 'invalid');
  const lines = splitLines(text);
  const variants: HlsVariant[] = [];
  const renditions: HlsRendition[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      let j = i + 1;
      while (j < lines.length && (lines[j] ?? '').startsWith('#')) j++;
      const uri = lines[j];
      if (uri === undefined) break;
      const bw = Number(attrs['BANDWIDTH'] ?? attrs['AVERAGE-BANDWIDTH']);
      variants.push({
        url: resolve(uri, baseUrl),
        bandwidth: Number.isFinite(bw) && bw > 0 ? bw : null,
        resolution: parseResolution(attrs['RESOLUTION']),
        codecs: attrs['CODECS'] ?? null,
        audioGroup: attrs['AUDIO'] ?? null,
      });
      i = j;
    } else if (line.startsWith('#EXT-X-MEDIA:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MEDIA:'.length));
      const type = (attrs['TYPE'] ?? '').toUpperCase();
      if (type !== 'AUDIO' && type !== 'SUBTITLES' && type !== 'VIDEO' && type !== 'CLOSED-CAPTIONS') continue;
      renditions.push({
        type,
        groupId: attrs['GROUP-ID'] ?? '',
        name: attrs['NAME'] ?? '',
        language: attrs['LANGUAGE'] ?? null,
        url: attrs['URI'] ? resolve(attrs['URI'], baseUrl) : null,
        isDefault: (attrs['DEFAULT'] ?? '').toUpperCase() === 'YES',
        autoselect: (attrs['AUTOSELECT'] ?? '').toUpperCase() === 'YES',
      });
    }
  }
  if (variants.length === 0) throw new HlsError('La master playlist no contiene variantes.', 'invalid');
  return { type: 'master', variants, renditions };
}

function parseByteRange(value: string, lastEnd: Map<string, number>, url: string): ByteRange {
  const [lenStr, offStr] = value.split('@');
  const length = Number(lenStr);
  if (!Number.isFinite(length) || length <= 0) throw new HlsError('BYTERANGE inválido.', 'invalid');
  const offset = offStr !== undefined && offStr !== '' ? Number(offStr) : (lastEnd.get(url) ?? 0);
  if (!Number.isFinite(offset) || offset < 0) throw new HlsError('BYTERANGE inválido.', 'invalid');
  lastEnd.set(url, offset + length);
  return { offset, length };
}

function ivFromHex(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, '');
  if (!/^[0-9a-f]*$/i.test(clean) || clean.length === 0 || clean.length > 32) {
    throw new HlsError('IV de cifrado inválido.', 'invalid');
  }
  const padded = clean.padStart(32, '0');
  const iv = new Uint8Array(16);
  for (let i = 0; i < 16; i++) iv[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  return iv;
}

/** IV por defecto: número de secuencia como entero big-endian de 128 bits. */
export function ivFromSequence(sequence: number): Uint8Array {
  const iv = new Uint8Array(16);
  let n = sequence;
  for (let i = 15; i >= 8 && n > 0; i--) {
    iv[i] = n % 256;
    n = Math.floor(n / 256);
  }
  return iv;
}

interface KeyState {
  uri: string;
  iv: Uint8Array | null;
}

export function parseMediaPlaylist(text: string, baseUrl: string): MediaPlaylist {
  if (!isHlsText(text)) throw new HlsError('No es una playlist HLS válida.', 'invalid');
  const lines = splitLines(text);

  let mediaSequence = 0;
  let targetDuration: number | null = null;
  let endList = false;
  let key: KeyState | null = null;
  let pendingDuration: number | null = null;
  let pendingRange: string | null = null;
  let mapRef: { url: string; range: ByteRange | null; key: KeyState | null } | null = null;
  const lastEnd = new Map<string, number>();
  const raw: { url: string; duration: number; range: ByteRange | null; key: KeyState | null }[] = [];

  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = Number(line.split(':')[1]) || 0;
    } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const v = Number(line.split(':')[1]);
      targetDuration = Number.isFinite(v) ? v : null;
    } else if (line.startsWith('#EXT-X-ENDLIST')) {
      endList = true;
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      const method = (attrs['METHOD'] ?? '').toUpperCase();
      const format = attrs['KEYFORMAT'] ?? 'identity';
      if (method === 'NONE') {
        key = null;
      } else if (method === 'AES-128' && format === 'identity' && attrs['URI']) {
        key = { uri: resolve(attrs['URI'], baseUrl), iv: attrs['IV'] ? ivFromHex(attrs['IV']) : null };
      } else {
        throw new HlsError(DRM_ERROR, 'protected');
      }
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (!attrs['URI']) throw new HlsError('EXT-X-MAP sin URI.', 'invalid');
      const url = resolve(attrs['URI'], baseUrl);
      const range = attrs['BYTERANGE'] ? parseByteRange(attrs['BYTERANGE'], new Map(), url) : null;
      mapRef = { url, range, key };
    } else if (line.startsWith('#EXTINF:')) {
      const d = Number((line.slice('#EXTINF:'.length).split(',')[0] ?? '').trim());
      pendingDuration = Number.isFinite(d) && d >= 0 ? d : 0;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.slice('#EXT-X-BYTERANGE:'.length).trim();
    } else if (!line.startsWith('#')) {
      if (pendingDuration === null) continue; // URI sin EXTINF: se ignora
      const url = resolve(line, baseUrl);
      const range = pendingRange ? parseByteRange(pendingRange, lastEnd, url) : null;
      raw.push({ url, duration: pendingDuration, range, key });
      pendingDuration = null;
      pendingRange = null;
    }
  }

  if (!endList) throw new HlsError(LIVE_ERROR, 'live');
  if (raw.length === 0) throw new HlsError('La playlist no contiene segmentos.', 'invalid');

  const toKey = (k: KeyState | null, sequence: number): HlsKey | null =>
    k ? { method: 'AES-128', uri: k.uri, iv: k.iv ?? ivFromSequence(sequence) } : null;

  const segments: HlsSegment[] = raw.map((s, idx) => {
    const sequence = mediaSequence + idx;
    return { url: s.url, duration: s.duration, sequence, byteRange: s.range, key: toKey(s.key, sequence) };
  });
  const initSegment: HlsInitSegment | null = mapRef
    ? { url: mapRef.url, byteRange: mapRef.range, key: toKey(mapRef.key, mediaSequence) }
    : null;
  const totalDuration = segments.reduce((sum, s) => sum + s.duration, 0);
  const fmp4Ext = /\.(m4s|mp4|m4v|m4a|cmfv|cmfa)$/i;
  const isFmp4 = initSegment !== null || segments.some((s) => fmp4Ext.test(new URL(s.url).pathname));

  return { type: 'media', segments, initSegment, mediaSequence, targetDuration, totalDuration, isFmp4 };
}

export function parsePlaylist(text: string, baseUrl: string): HlsPlaylist {
  if (!isHlsText(text)) throw new HlsError('No es una playlist HLS válida.', 'invalid');
  return isMasterPlaylist(text) ? parseMasterPlaylist(text, baseUrl) : parseMediaPlaylist(text, baseUrl);
}

/** Etiqueta legible de calidad. */
export function variantLabel(v: { height: number | null; bandwidth: number | null }): string {
  if (v.height) return `${v.height}p`;
  if (v.bandwidth) return `${Math.round(v.bandwidth / 1000)} kbps`;
  return 'Auto';
}

/** Compara dos URLs ignorando hash y query (mismo origen + ruta = mismo recurso). */
export function urlsMatch(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin === ub.origin && ua.pathname === ub.pathname;
  } catch {
    return a === b;
  }
}

/** Convierte un master ya parseado en la info que muestra el popup. */
/** Rendición de audio separada de un grupo: DEFAULT=YES, si no AUTOSELECT=YES, si no la primera con URI. */
export function pickAudioRendition(renditions: HlsRendition[], groupId: string): HlsRendition | null {
  const withUri = renditions.filter((r) => r.type === 'AUDIO' && r.groupId === groupId && r.url !== null);
  return withUri.find((r) => r.isDefault) ?? withUri.find((r) => r.autoselect) ?? withUri[0] ?? null;
}

/** Texto corto del audio elegido (idioma o nombre) para mostrar en el popup. */
function audioLabelOf(r: HlsRendition): string | null {
  return r.name || r.language || null;
}

/** Convierte un master ya parseado en la info que muestra el popup. */
export function masterToInfo(master: MasterPlaylist, durationSec: number | null): HlsInfo {
  const variants: HlsVariantInfo[] = master.variants
    .map((v) => {
      const height = v.resolution?.height ?? null;
      const audio = v.audioGroup !== null ? pickAudioRendition(master.renditions, v.audioGroup) : null;
      return {
        url: v.url,
        bandwidth: v.bandwidth,
        resolution: v.resolution ? `${v.resolution.width}x${v.resolution.height}` : null,
        height,
        label: variantLabel({ height, bandwidth: v.bandwidth }),
        separateAudio: audio !== null,
        audioUrl: audio?.url ?? null,
        audioLabel: audio ? audioLabelOf(audio) : null,
      };
    })
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
  const childUrls = [
    ...master.variants.map((v) => v.url),
    ...master.renditions.flatMap((r) => (r.url ? [r.url] : [])),
  ];
  return { role: 'master', variants, durationSec, childUrls };
}

function singleVariant(url: string): HlsVariantInfo {
  return { url, bandwidth: null, resolution: null, height: null, label: 'Auto', separateAudio: false, audioUrl: null, audioLabel: null };
}

export function mediaToInfo(media: MediaPlaylist, url: string): HlsInfo {
  return { role: 'media', variants: [singleVariant(url)], durationSec: media.totalDuration, childUrls: [] };
}

/** Info para un manifest que no se pudo leer/analizar (se muestra con el motivo). */
export function errorInfo(url: string, message: string, errorKind: 'unsupported' | 'failed' = 'failed'): HlsInfo {
  return { role: 'media', variants: [singleVariant(url)], durationSec: null, childUrls: [], error: message, errorKind };
}
