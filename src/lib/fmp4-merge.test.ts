import { describe, expect, it } from 'vitest';
import { Fmp4MergeError, mergeFmp4 } from './fmp4-merge';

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
