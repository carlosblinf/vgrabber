import { describe, expect, it } from 'vitest';
import { Fmp4MergeError, coreRateFromAsc, mergeFmp4 } from './fmp4-merge';

// --- helpers de cajas sintéticas ------------------------------------------------------------

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(payload);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function u32s(...n: number[]): Uint8Array {
  const out = new Uint8Array(n.length * 4);
  const dv = new DataView(out.buffer);
  n.forEach((v, i) => dv.setUint32(i * 4, v));
  return out;
}

const ascii = (s: string): Uint8Array => new Uint8Array([...s].map((c) => c.charCodeAt(0)));

function ftyp(): Uint8Array {
  return box('ftyp', ascii('iso5'), u32s(0), ascii('iso5'), ascii('cmfc'));
}

/** mvhd v0: 100 bytes de payload, next_track_ID al final. */
function mvhd(nextId: number): Uint8Array {
  const p = new Uint8Array(100);
  const dv = new DataView(p.buffer);
  dv.setUint32(12, 1000); // timescale
  dv.setUint32(96, nextId);
  return box('mvhd', p);
}

function tkhd(id: number): Uint8Array {
  const p = new Uint8Array(84);
  new DataView(p.buffer).setUint32(12, id); // v0: ver/flags, creation, mod, track_ID
  return box('tkhd', p);
}

function mdhd(timescale: number): Uint8Array {
  const p = new Uint8Array(24);
  new DataView(p.buffer).setUint32(12, timescale);
  return box('mdhd', p);
}

function trak(id: number, timescale: number): Uint8Array {
  return box('trak', tkhd(id), box('mdia', mdhd(timescale)));
}

function trex(id: number): Uint8Array {
  return box('trex', u32s(0, id, 1, 0, 0, 0));
}

function init(id: number, timescale: number, nextId = id + 1): Uint8Array[] {
  return [ftyp(), box('moov', mvhd(nextId), trak(id, timescale), box('mvex', box('mehd', u32s(0, 5000)), trex(id)))];
}

/** tfhd con flags dados (0x20000 = default-base-is-moof). */
function tfhd(id: number, flags = 0x20000): Uint8Array {
  return box('tfhd', u32s(flags, id));
}

function tfdt(time: number): Uint8Array {
  return box('tfdt', u32s(0, time));
}

function fragment(seq: number, id: number, time: number, data: number[], tfhdFlags?: number): Uint8Array[] {
  const trun = box('trun', u32s(0x1, 1, 0));
  const moof = box('moof', box('mfhd', u32s(0, seq)), box('traf', tfhd(id, tfhdFlags), tfdt(time), trun));
  return [moof, box('mdat', new Uint8Array(data))];
}

// --- helpers de lectura del resultado ----------------------------------------------------------

interface Parsed {
  type: string;
  data: Uint8Array;
  headerSize: number;
}

function parse(buf: Uint8Array): Parsed[] {
  const out: Parsed[] = [];
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let pos = 0; pos < buf.length; ) {
    let size = dv.getUint32(pos);
    let headerSize = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(pos + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = buf.length - pos;
    }
    out.push({ type: String.fromCharCode(...buf.subarray(pos + 4, pos + 8)), data: buf.subarray(pos, pos + size), headerSize });
    pos += size;
  }
  return out;
}

const kids = (b: Parsed): Parsed[] => parse(b.data.subarray(8));
const u32 = (b: Uint8Array, at: number): number => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at);

function result(chunks: Uint8Array[]) {
  const top = parse(concat(chunks));
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Error('sin moov');
  const frags: { id: number; seq: number; time: number; mdat: Uint8Array }[] = [];
  for (let i = 0; i < top.length; i++) {
    const b = top[i];
    if (b?.type !== 'moof') continue;
    const k = kids(b);
    const traf = kids(k.find((x) => x.type === 'traf') as Parsed);
    frags.push({
      id: u32(traf.find((x) => x.type === 'tfhd')!.data, 12),
      seq: u32(k.find((x) => x.type === 'mfhd')!.data, 12),
      time: u32(traf.find((x) => x.type === 'tfdt')!.data, 12),
      mdat: (top[i + 1] as Parsed).data.subarray((top[i + 1] as Parsed).headerSize),
    });
  }
  const moovKids = kids(moov);
  return { top, moov, moovKids, frags };
}

// --- tests --------------------------------------------------------------------------------------

describe('mergeFmp4', () => {
  it('une video y audio con track_ID en colisión: reasigna IDs, intercala por tiempo y no toca los mdat', () => {
    const video = [...init(1, 90000), ...fragment(1, 1, 0, [1, 1]), ...fragment(2, 1, 180000, [2, 2])]; // 0 s y 2 s
    const audio = [...init(1, 48000), ...fragment(1, 1, 0, [9]), ...fragment(2, 1, 48000, [8]), ...fragment(3, 1, 144000, [7])]; // 0 s, 1 s, 3 s
    const r = result(mergeFmp4(video, audio));

    expect(r.top[0]?.type).toBe('ftyp');
    expect(r.top[1]?.type).toBe('moov');
    const traks = r.moovKids.filter((b) => b.type === 'trak');
    expect(traks).toHaveLength(2);
    const ids = traks.map((t) => u32(kids(t).find((x) => x.type === 'tkhd')!.data, 20));
    expect(ids).toEqual([1, 2]);
    expect(u32(r.moovKids.find((b) => b.type === 'mvhd')!.data, 8 + 96)).toBe(3);
    const mvex = kids(r.moovKids.find((b) => b.type === 'mvex')!);
    expect(mvex.some((b) => b.type === 'mehd')).toBe(false);
    expect(mvex.filter((b) => b.type === 'trex').map((t) => u32(t.data, 12))).toEqual([1, 2]);

    // Orden: v0s, a0s (empate: gana el video), a1s, v2s, a3s
    expect(r.frags.map((f) => [f.id, f.time])).toEqual([
      [1, 0],
      [2, 0],
      [2, 48000],
      [1, 180000],
      [2, 144000],
    ]);
    expect(r.frags.map((f) => f.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(r.frags.map((f) => Array.from(f.mdat))).toEqual([[1, 1], [9], [8], [2, 2], [7]]);
  });

  it('sin colisión conserva los IDs originales', () => {
    const video = [...init(1, 1000), ...fragment(1, 1, 0, [1])];
    const audio = [...init(2, 1000), ...fragment(1, 2, 0, [2])];
    const r = result(mergeFmp4(video, audio));
    const ids = r.moovKids.filter((b) => b.type === 'trak').map((t) => u32(kids(t).find((x) => x.type === 'tkhd')!.data, 20));
    expect(ids).toEqual([1, 2]);
    expect(r.frags.map((f) => f.id)).toEqual([1, 2]);
  });

  it('reutiliza los mdat sin copiarlos', () => {
    const vFrag = fragment(1, 1, 0, [1, 2, 3]);
    const aFrag = fragment(1, 1, 0, [4, 5]);
    const out = mergeFmp4([...init(1, 1000), ...vFrag], [...init(1, 1000), ...aFrag]);
    for (const orig of [vFrag[1], aFrag[1]] as Uint8Array[]) {
      expect(out.some((c) => c.buffer === orig.buffer && c.byteOffset === orig.byteOffset && c.length === orig.length)).toBe(true);
    }
  });

  it('acepta cajas con largesize (size = 1) y size = 0 en el último mdat', () => {
    const big = (type: string, payload: Uint8Array): Uint8Array => {
      const out = new Uint8Array(16 + payload.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, 1);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      dv.setBigUint64(8, BigInt(out.length));
      out.set(payload, 16);
      return out;
    };
    const [moof] = fragment(1, 1, 0, [1]);
    const lastMdat = box('mdat', new Uint8Array([6, 6]));
    new DataView(lastMdat.buffer).setUint32(0, 0);
    const video = [...init(1, 1000), moof as Uint8Array, big('mdat', new Uint8Array([5]))];
    const audio = [...init(2, 1000), ...fragment(1, 2, 1000, [3]).slice(0, 1), lastMdat];
    const r = result(mergeFmp4(video, audio));
    expect(r.frags.map((f) => Array.from(f.mdat))).toEqual([[5], [6, 6]]);
  });

  it('caja truncada lanza un error claro', () => {
    const [moof, mdat] = fragment(1, 1, 0, [1, 2, 3, 4]);
    const truncated = (mdat as Uint8Array).subarray(0, (mdat as Uint8Array).length - 2);
    const audio = [...init(2, 1000), ...fragment(1, 2, 0, [1])];
    expect(() => mergeFmp4([...init(1, 1000), moof as Uint8Array, truncated], audio)).toThrow(/truncada/);
    expect(() => mergeFmp4([...init(1, 1000), new Uint8Array([0, 0, 0])], audio)).toThrow(/truncada/);
    expect(() => mergeFmp4(audio, [...init(1, 1000), moof as Uint8Array, truncated])).toThrow(/audio.*truncada/);
  });

  it('sin moov lanza error', () => {
    const noInit = [...fragment(1, 1, 0, [1])];
    const ok = [...init(2, 1000), ...fragment(1, 2, 0, [1])];
    expect(() => mergeFmp4(noInit, ok)).toThrow(/video.*moov/);
    expect(() => mergeFmp4(ok, noInit)).toThrow(/audio.*moov/);
  });

  it('sin fragmentos lanza error', () => {
    const ok = [...init(2, 1000), ...fragment(1, 2, 0, [1])];
    expect(() => mergeFmp4(init(1, 1000), ok)).toThrow(/fragmentos/);
    expect(() => mergeFmp4([], ok)).toThrow(/no hay datos/);
  });

  it('base_data_offset explícito lanza un error "unsupported"', () => {
    const video = [...init(1, 1000), ...fragment(1, 1, 0, [1], 0x1)];
    const audio = [...init(2, 1000), ...fragment(1, 2, 0, [1])];
    let err: unknown;
    try {
      mergeFmp4(video, audio);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Fmp4MergeError);
    expect((err as Fmp4MergeError).code).toBe('unsupported');
    expect((err as Error).message).toMatch(/base_data_offset/);
  });

  it('moof sin mdat contiguo es "unsupported"', () => {
    const [moof] = fragment(1, 1, 0, [1]);
    const audio = [...init(2, 1000), ...fragment(1, 2, 0, [1])];
    expect(() => mergeFmp4([...init(1, 1000), moof as Uint8Array, box('free')], audio)).toThrow(Fmp4MergeError);
  });
});

// --- HE-AAC / SBR explícito: samplerate de mp4a ------------------------------------------------

function esds(asc: number[]): Uint8Array {
  const dsi = [0x05, asc.length, ...asc];
  const dc = [0x04, 13 + dsi.length, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...dsi];
  const es = [0x03, 3 + dc.length, 0, 1, 0, ...dc];
  return box('esds', u32s(0), new Uint8Array(es));
}

function mp4aEntry(sampleRate: number, ...inner: Uint8Array[]): Uint8Array {
  const head = new Uint8Array(28);
  const dv = new DataView(head.buffer);
  dv.setUint16(6, 1); // data_reference_index
  dv.setUint16(16, 2); // channelcount
  dv.setUint16(18, 16); // samplesize
  dv.setUint32(24, sampleRate * 65536);
  return box('mp4a', head, ...inner);
}

function audioInit(id: number, entry: Uint8Array): Uint8Array[] {
  const stsd = box('stsd', u32s(0, 1), entry);
  const mdia = box('mdia', mdhd(44100), box('minf', box('stbl', stsd)));
  return [ftyp(), box('moov', mvhd(id + 1), box('trak', tkhd(id), mdia), box('mvex', trex(id)))];
}

/** samplerate (parte entera) de la mp4a de la trak de audio del resultado. */
function mergedRate(audio: Uint8Array[]): number {
  const video = [...init(1, 90000), ...fragment(1, 1, 0, [1])];
  const r = result(mergeFmp4(video, [...audio, ...fragment(1, 2, 0, [2])]));
  const trak2 = r.moovKids.filter((b) => b.type === 'trak')[1] as Parsed;
  const mdia = kids(trak2).find((x) => x.type === 'mdia') as Parsed;
  const stbl = kids(kids(mdia).find((x) => x.type === 'minf') as Parsed).find((x) => x.type === 'stbl') as Parsed;
  const stsd = kids(stbl).find((x) => x.type === 'stsd') as Parsed;
  const mp4a = parse(stsd.data.subarray(16))[0] as Parsed;
  return u32(mp4a.data, 8 + 24) / 65536;
}

describe('mergeFmp4: samplerate de mp4a con SBR explícito', () => {
  it('HE-AAC (ASC 2b 92 08 00): pone la tasa del núcleo (22050) y no muta el init original', () => {
    const a = audioInit(2, mp4aEntry(44100, esds([0x2b, 0x92, 0x08, 0x00])));
    const snapshot = a.map((c) => c.slice());
    expect(mergedRate(a)).toBe(22050);
    expect(a.map((c) => Array.from(c))).toEqual(snapshot.map((c) => Array.from(c)));
  });

  it('AAC-LC normal (12 10): no toca el samplerate', () => {
    expect(mergedRate(audioInit(2, mp4aEntry(44100, esds([0x12, 0x10]))))).toBe(44100);
  });

  it('esds truncado o ausente: no lanza y no cambia nada', () => {
    expect(mergedRate(audioInit(2, mp4aEntry(44100, esds([0x2b, 0x92]))))).toBe(44100);
    expect(mergedRate(audioInit(2, mp4aEntry(44100)))).toBe(44100);
    const truncated = esds([0x2b, 0x92, 0x08, 0x00]);
    expect(mergedRate(audioInit(2, mp4aEntry(44100, truncated.subarray(0, 14))))).toBe(44100);
  });

  it('índice 0xF con SBR: usa la tasa explícita', () => {
    // AOT 5 (00101), sfi 1111, rate 24000 = 0x005DC0 (24 bits), ch 2 (0010), extSfi 0100, AOT 2 (00010)
    const bits = '00101' + '1111' + '000000000101110111000000' + '0010' + '0100' + '00010';
    const padded = bits.padEnd(Math.ceil(bits.length / 8) * 8, '0');
    const asc = padded.match(/.{8}/g)!.map((b) => parseInt(b, 2));
    expect(coreRateFromAsc(new Uint8Array(asc))).toBe(24000);
    expect(mergedRate(audioInit(2, mp4aEntry(44100, esds(asc))))).toBe(24000);
  });

  it('coreRateFromAsc: casos básicos', () => {
    expect(coreRateFromAsc(new Uint8Array([0x2b, 0x92, 0x08, 0x00]))).toBe(22050);
    expect(coreRateFromAsc(new Uint8Array([0x12, 0x10]))).toBeNull();
    expect(coreRateFromAsc(new Uint8Array([]))).toBeNull();
    expect(coreRateFromAsc(new Uint8Array([0x2b]))).toBeNull();
  });
});
