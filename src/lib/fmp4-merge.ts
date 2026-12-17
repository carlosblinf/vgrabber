/**
 * Unión pura (sin APIs de extensión) de dos fMP4 (video y audio, ya concatenables: init + fragmentos)
 * en uno solo, sin recodificar. Sin dependencias: ISO-BMFF a mano con DataView/Uint8Array.
 *
 * Cajas que entiende: ftyp, moov (mvhd, trak/tkhd, trak/mdia/mdhd, mvex/mehd/trex), moof (mfhd,
 * traf/tfhd, traf/tfdt) y mdat. El resto de cajas de primer nivel (styp, sidx, emsg, free...) se descarta.
 *
 * Limitaciones (se lanza Fmp4MergeError, nunca se produce un archivo corrupto en silencio):
 *  - cada `moof` debe ir seguido de su `mdat` contiguo (si no: 'unsupported');
 *  - `tfhd` con `base_data_offset` explícito (offset absoluto en el archivo original): 'unsupported';
 *  - cada entrada debe tener `moov` con `mvex` (fMP4 fragmentado) y al menos un fragmento;
 *  - las cajas no pueden quedar partidas entre trozos de la lista (cada segmento HLS es una unidad de cajas completas).
 * Los datos de los `mdat` no se copian ni se tocan: solo se reescriben cabeceras pequeñas (moov, moof).
 */

export type Fmp4MergeErrorCode = 'invalid' | 'unsupported';

export class Fmp4MergeError extends Error {
  readonly code: Fmp4MergeErrorCode;
  constructor(message: string, code: Fmp4MergeErrorCode = 'invalid') {
    super(message);
    this.name = 'Fmp4MergeError';
    this.code = code;
  }
}

interface Box {
  type: string;
  /** Posición dentro del buffer padre. */
  start: number;
  headerSize: number;
  /** La caja completa (vista, sin copiar). */
  data: Uint8Array;
}

const MAX_BOXES_PER_LEVEL = 1_000_000; // tope de cajas por nivel: protege de entradas absurdas

function view(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

function fourcc(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at] ?? 0, b[at + 1] ?? 0, b[at + 2] ?? 0, b[at + 3] ?? 0);
}

/** Lista las cajas de `buf[from, to)` con comprobación estricta de límites. */
function parseBoxes(buf: Uint8Array, label: string, from = 0, to = buf.length): Box[] {
  const out: Box[] = [];
  const dv = view(buf);
  let pos = from;
  while (pos < to) {
    if (out.length > MAX_BOXES_PER_LEVEL) throw new Fmp4MergeError(`${label}: demasiadas cajas.`);
    if (to - pos < 8) throw new Fmp4MergeError(`${label}: caja truncada (cabecera incompleta).`);
    let size = dv.getUint32(pos);
    const type = fourcc(buf, pos + 4);
    let headerSize = 8;
    if (size === 1) {
      if (to - pos < 16) throw new Fmp4MergeError(`${label}: caja '${type}' truncada (largesize incompleto).`);
      const big = dv.getBigUint64(pos + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Fmp4MergeError(`${label}: caja '${type}' con tamaño inválido.`);
      size = Number(big);
      headerSize = 16;
    } else if (size === 0) {
      size = to - pos; // hasta el final del contenedor
    }
    if (size < headerSize) throw new Fmp4MergeError(`${label}: caja '${type}' con tamaño inválido.`);
    if (pos + size > to) throw new Fmp4MergeError(`${label}: caja '${type}' truncada (faltan datos).`);
    out.push({ type, start: pos, headerSize, data: buf.subarray(pos, pos + size) });
    pos += size;
  }
  return out;
}

function children(box: Box, label: string): Box[] {
  return parseBoxes(box.data, label, box.headerSize, box.data.length);
}

function find(list: Box[], type: string): Box | undefined {
  return list.find((b) => b.type === type);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function makeBox(type: string, parts: Uint8Array[]): Uint8Array {
  const payload = concat(parts);
  const out = new Uint8Array(8 + payload.length);
  const dv = view(out);
  dv.setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

/** Comprueba que la caja tenga al menos `need` bytes de payload antes de leer/escribir campos fijos. */
function requirePayload(box: Box, need: number, label: string): void {
  if (box.data.length - box.headerSize < need) throw new Fmp4MergeError(`${label}: caja '${box.type}' demasiado corta.`);
}

function tkhdIdOffset(box: Box, label: string): number {
  requirePayload(box, 4, label);
  const version = box.data[box.headerSize] ?? 0;
  const off = box.headerSize + (version === 1 ? 20 : 12);
  requirePayload(box, off + 4 - box.headerSize, label);
  return off;
}

function mdhdTimescale(mdhd: Box, label: string): number {
  requirePayload(mdhd, 4, label);
  const version = mdhd.data[mdhd.headerSize] ?? 0;
  const off = mdhd.headerSize + (version === 1 ? 20 : 12);
  requirePayload(mdhd, off + 4 - mdhd.headerSize, label);
  return view(mdhd.data).getUint32(off);
}

interface TrakInfo {
  box: Box;
  id: number;
  timescale: number;
}

function readTrak(trak: Box, label: string): TrakInfo {
  const kids = children(trak, label);
  const tkhd = find(kids, 'tkhd');
  if (!tkhd) throw new Fmp4MergeError(`${label}: trak sin tkhd.`);
  const id = view(tkhd.data).getUint32(tkhdIdOffset(tkhd, label));
  const mdia = find(kids, 'mdia');
  const mdhd = mdia ? find(children(mdia, label), 'mdhd') : undefined;
  if (!mdhd) throw new Fmp4MergeError(`${label}: trak sin mdhd.`);
  const timescale = mdhdTimescale(mdhd, label);
  if (timescale === 0) throw new Fmp4MergeError(`${label}: timescale 0 en mdhd.`);
  return { box: trak, id, timescale };
}

interface Fragment {
  moof: Box;
  mdat: Box;
  /** Segundos (baseMediaDecodeTime / timescale). */
  time: number;
}

interface Source {
  ftyp: Box | undefined;
  moov: Box;
  moovKids: Box[];
  traks: TrakInfo[];
  fragments: Fragment[];
}

function readTfdtSeconds(traf: Box, timescaleOf: (id: number) => number, label: string): number | null {
  const kids = children(traf, label);
  const tfhd = find(kids, 'tfhd');
  const tfdt = find(kids, 'tfdt');
  if (!tfhd || !tfdt) return null;
  requirePayload(tfhd, 8, label);
  const id = view(tfhd.data).getUint32(tfhd.headerSize + 4);
  requirePayload(tfdt, 4, label);
  const version = tfdt.data[tfdt.headerSize] ?? 0;
  const dv = view(tfdt.data);
  let base: number;
  if (version === 1) {
    requirePayload(tfdt, 12, label);
    base = Number(dv.getBigUint64(tfdt.headerSize + 4));
  } else {
    requirePayload(tfdt, 8, label);
    base = dv.getUint32(tfdt.headerSize + 4);
  }
  return base / timescaleOf(id);
}

function readSource(chunks: Uint8Array[], label: string): Source {
  if (chunks.length === 0) throw new Fmp4MergeError(`${label}: no hay datos.`);
  const top = chunks.flatMap((c) => parseBoxes(c, label));
  const moov = find(top, 'moov');
  if (!moov) throw new Fmp4MergeError(`${label}: falta la caja moov (sin inicialización).`);
  const moovKids = children(moov, label);
  if (!find(moovKids, 'mvhd')) throw new Fmp4MergeError(`${label}: moov sin mvhd.`);
  if (!find(moovKids, 'mvex')) throw new Fmp4MergeError(`${label}: no es un MP4 fragmentado (falta mvex).`);
  const traks = moovKids.filter((b) => b.type === 'trak').map((t) => readTrak(t, label));
  if (traks.length === 0) throw new Fmp4MergeError(`${label}: moov sin pistas.`);
  const scales = new Map(traks.map((t) => [t.id, t.timescale]));
  const timescaleOf = (id: number): number => {
    const s = scales.get(id);
    if (!s) throw new Fmp4MergeError(`${label}: un fragmento referencia una pista inexistente.`);
    return s;
  };

  const fragments: Fragment[] = [];
  let lastTime = 0;
  for (let i = 0; i < top.length; i++) {
    const box = top[i];
    if (!box || box.type !== 'moof') continue;
    const mdat = top[i + 1];
    if (!mdat || mdat.type !== 'mdat') {
      throw new Fmp4MergeError(`${label}: un moof no va seguido de su mdat contiguo (no soportado).`, 'unsupported');
    }
    const traf = find(children(box, label), 'traf');
    const t = traf ? readTfdtSeconds(traf, timescaleOf, label) : null;
    lastTime = t ?? lastTime;
    fragments.push({ moof: box, mdat, time: lastTime });
    i++;
  }
  if (fragments.length === 0) throw new Fmp4MergeError(`${label}: no contiene fragmentos (moof/mdat).`);
  return { ftyp: find(top, 'ftyp'), moov, moovKids, traks, fragments };
}

function brandsOf(ftyp: Box | undefined): string[] {
  if (!ftyp) return [];
  const out: string[] = [];
  for (let at = ftyp.headerSize + 8; at + 4 <= ftyp.data.length; at += 4) out.push(fourcc(ftyp.data, at));
  return out;
}

function buildFtyp(a: Source, b: Source): Uint8Array {
  const brands = [...new Set(['isom', 'iso5', 'iso6', 'mp41', ...brandsOf(a.ftyp), ...brandsOf(b.ftyp)])];
  const payload = new Uint8Array(8 + brands.length * 4);
  const dv = view(payload);
  for (let i = 0; i < 4; i++) payload[i] = 'isom'.charCodeAt(i);
  dv.setUint32(4, 512);
  brands.forEach((br, i) => {
    for (let k = 0; k < 4; k++) payload[8 + i * 4 + k] = br.charCodeAt(k);
  });
  return makeBox('ftyp', [payload]);
}

function patchMvhdNextTrackId(mvhd: Box, next: number, label: string): Uint8Array {
  requirePayload(mvhd, 4, label);
  const version = mvhd.data[mvhd.headerSize] ?? 0;
  const off = mvhd.headerSize + (version === 1 ? 108 : 96);
  requirePayload(mvhd, off + 4 - mvhd.headerSize, label);
  const copy = mvhd.data.slice();
  view(copy).setUint32(off, next);
  return copy;
}

const SAMPLING_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

/**
 * Tasa del núcleo (AAC) de un AudioSpecificConfig con SBR (AOT 5) o PS (AOT 29) explícitos; `null` si no hay
 * extensión explícita o el ASC no es parseable. Nunca lanza.
 */
export function coreRateFromAsc(asc: Uint8Array): number | null {
  let bit = 0;
  const total = asc.length * 8;
  const read = (n: number): number | null => {
    if (bit + n > total) return null;
    let v = 0;
    for (let i = 0; i < n; i++) {
      v = v * 2 + (((asc[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
      bit++;
    }
    return v;
  };
  let aot = read(5);
  if (aot === null) return null;
  if (aot === 31) {
    const ext = read(6);
    if (ext === null) return null;
    aot = 32 + ext;
  }
  const sfi = read(4);
  if (sfi === null) return null;
  let rate: number | undefined;
  if (sfi === 15) {
    const explicit = read(24);
    if (explicit === null) return null;
    rate = explicit;
  } else {
    rate = SAMPLING_RATES[sfi];
  }
  if (read(4) === null) return null; // channelConfiguration
  if (aot !== 5 && aot !== 29) return null;
  if (read(4) === null) return null; // extensionSamplingFrequencyIndex (debe existir)
  return rate !== undefined && rate > 0 ? rate : null;
}

/** Extrae el DecoderSpecificInfo (ASC) del payload de un `esds` (tras version/flags); null si no se encuentra. */
function ascFromEsds(es: Uint8Array): Uint8Array | null {
  const readLen = (at: number): { len: number; next: number } | null => {
    let len = 0;
    for (let i = 0; i < 4; i++) {
      const b = es[at + i];
      if (b === undefined) return null;
      len = len * 128 + (b & 0x7f);
      if (!(b & 0x80)) return { len, next: at + i + 1 };
    }
    return null;
  };
  let pos = 0;
  // ES_Descr (0x03)
  if (es[pos] !== 0x03) return null;
  const esLen = readLen(pos + 1);
  if (!esLen) return null;
  pos = esLen.next;
  const flags = es[pos + 2];
  if (flags === undefined) return null;
  pos += 3;
  if (flags & 0x80) pos += 2;
  if (flags & 0x40) pos += 1 + (es[pos] ?? 0);
  if (flags & 0x20) pos += 2;
  // DecoderConfigDescr (0x04)
  if (es[pos] !== 0x04) return null;
  const dcLen = readLen(pos + 1);
  if (!dcLen) return null;
  pos = dcLen.next + 13;
  // DecSpecificInfo (0x05)
  if (es[pos] !== 0x05) return null;
  const dsLen = readLen(pos + 1);
  if (!dsLen || dsLen.next + dsLen.len > es.length) return null;
  return es.subarray(dsLen.next, dsLen.next + dsLen.len);
}

/**
 * HE-AAC con SBR explícito: algunos reproductores (PotPlayer) toman el samplerate de `mp4a` como tasa del núcleo
 * y le aplican SBR otra vez (reproducción a doble velocidad o más). Se reescribe ese campo en la COPIA de la trak
 * con la tasa del núcleo del ASC. Cualquier caja rara o truncada: no se parchea (no lanza).
 */
function patchSbrSampleRate(trak: Uint8Array, headerSize: number): void {
  try {
    const path = ['mdia', 'minf', 'stbl'];
    let box: { start: number; headerSize: number; data: Uint8Array } = { start: 0, headerSize, data: trak };
    for (const type of path) {
      const next = find(parseBoxes(trak, 'audio', box.start + box.headerSize, box.start + box.data.length), type);
      if (!next) return;
      box = next;
    }
    const stbl = box;
    const stsd = find(parseBoxes(trak, 'audio', stbl.start + stbl.headerSize, stbl.start + stbl.data.length), 'stsd');
    if (!stsd) return;
    const entriesStart = stsd.start + stsd.headerSize + 8; // version/flags + entry_count
    const entriesEnd = stsd.start + stsd.data.length;
    if (entriesStart > entriesEnd) return;
    for (const mp4a of parseBoxes(trak, 'audio', entriesStart, entriesEnd)) {
      if (mp4a.type !== 'mp4a') continue;
      const rateAt = mp4a.start + mp4a.headerSize + 24;
      const innerStart = mp4a.start + mp4a.headerSize + 28;
      const mp4aEnd = mp4a.start + mp4a.data.length;
      if (innerStart > mp4aEnd) continue;
      const esds = find(parseBoxes(trak, 'audio', innerStart, mp4aEnd), 'esds');
      if (!esds || esds.data.length - esds.headerSize < 4) continue;
      const asc = ascFromEsds(esds.data.subarray(esds.headerSize + 4));
      const core = asc ? coreRateFromAsc(asc) : null;
      if (core === null || core > 0xffff) continue;
      const dv = view(trak);
      dv.setUint16(rateAt, core);
      dv.setUint16(rateAt + 2, 0);
    }
  } catch (e) {
    if (!(e instanceof Fmp4MergeError)) throw e;
  }
}

function buildMoov(v: Source, a: Source): { moov: Uint8Array; audioIds: Map<number, number> } {
  const used = new Set(v.traks.map((t) => t.id));
  let maxId = Math.max(...used);
  const audioIds = new Map<number, number>();
  const audioTraks: Uint8Array[] = [];
  for (const t of a.traks) {
    const newId = used.has(t.id) ? ++maxId : t.id;
    used.add(newId);
    maxId = Math.max(maxId, newId);
    audioIds.set(t.id, newId);
    const copy = t.box.data.slice();
    const kids = parseBoxes(copy, 'audio', t.box.headerSize, copy.length);
    const tkhd = find(kids, 'tkhd');
    if (!tkhd) throw new Fmp4MergeError('audio: trak sin tkhd.');
    view(copy).setUint32(tkhd.start + tkhdIdOffset(tkhd, 'audio'), newId);
    patchSbrSampleRate(copy, t.box.headerSize);
    audioTraks.push(copy);
  }

  const mvhd = find(v.moovKids, 'mvhd');
  const vMvex = find(v.moovKids, 'mvex');
  const aMvex = find(a.moovKids, 'mvex');
  if (!mvhd || !vMvex || !aMvex) throw new Fmp4MergeError('video/audio: moov incompleto.');

  const audioTrex = children(aMvex, 'audio')
    .filter((b) => b.type === 'trex')
    .map((trex) => {
      requirePayload(trex, 8, 'audio');
      const copy = trex.data.slice();
      const dv = view(copy);
      const old = dv.getUint32(trex.headerSize + 4);
      dv.setUint32(trex.headerSize + 4, audioIds.get(old) ?? old);
      return copy;
    });
  // mehd (duración total) se descarta: es opcional y ya no describiría el archivo unido.
  const videoMvexKids = children(vMvex, 'video').filter((b) => b.type !== 'mehd').map((b) => b.data);
  const mvex = makeBox('mvex', [...videoMvexKids, ...audioTrex]);

  const moov = makeBox('moov', [
    patchMvhdNextTrackId(mvhd, maxId + 1, 'video'),
    ...v.traks.map((t) => t.box.data),
    ...audioTraks,
    mvex,
  ]);
  return { moov, audioIds };
}

/** Copia el moof (pequeño), renumera `mfhd` y, para audio, reasigna el track_ID de cada `tfhd`. */
function rewriteMoof(f: Fragment, seq: number, label: string, ids: Map<number, number> | null): Uint8Array {
  const copy = f.moof.data.slice();
  const dv = view(copy);
  for (const kid of parseBoxes(copy, label, f.moof.headerSize, copy.length)) {
    if (kid.type === 'mfhd') {
      requirePayload(kid, 8, label);
      dv.setUint32(kid.headerSize + kid.start + 4, seq);
    } else if (kid.type === 'traf') {
      const tfhd = find(parseBoxes(copy, label, kid.start + kid.headerSize, kid.start + kid.data.length), 'tfhd');
      if (!tfhd) throw new Fmp4MergeError(`${label}: traf sin tfhd.`);
      // tfhd.start es relativo a `copy` porque parseBoxes se llamó sobre el buffer completo.
      const pay = tfhd.start + tfhd.headerSize;
      requirePayload(tfhd, 8, label);
      const flags = dv.getUint32(pay) & 0xffffff;
      if (flags & 0x1) {
        throw new Fmp4MergeError(`${label}: tfhd con base_data_offset explícito no soportado.`, 'unsupported');
      }
      if (ids) {
        const old = dv.getUint32(pay + 4);
        dv.setUint32(pay + 4, ids.get(old) ?? old);
      }
    }
  }
  return copy;
}

/**
 * Une un fMP4 de video y uno de audio (listas de trozos: init + fragmentos) en un solo fMP4, con los
 * fragmentos de ambas pistas intercalados por tiempo. Devuelve la lista de trozos del archivo resultante.
 */
export function mergeFmp4(video: Uint8Array[], audio: Uint8Array[]): Uint8Array[] {
  const v = readSource(video, 'video');
  const a = readSource(audio, 'audio');
  const { moov, audioIds } = buildMoov(v, a);

  // Mezcla estable de dos listas ya ordenadas: en empate gana el video.
  const order: { f: Fragment; label: 'video' | 'audio' }[] = [];
  let i = 0;
  let j = 0;
  while (i < v.fragments.length || j < a.fragments.length) {
    const fv = v.fragments[i];
    const fa = a.fragments[j];
    if (fv && (!fa || fv.time <= fa.time)) {
      order.push({ f: fv, label: 'video' });
      i++;
    } else if (fa) {
      order.push({ f: fa, label: 'audio' });
      j++;
    }
  }

  const out: Uint8Array[] = [buildFtyp(v, a), moov];
  order.forEach(({ f, label }, idx) => {
    out.push(rewriteMoof(f, idx + 1, label, label === 'audio' ? audioIds : null));
    out.push(f.mdat.data); // sin copiar
  });
  return out;
}
