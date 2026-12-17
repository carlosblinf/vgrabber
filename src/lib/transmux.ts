import muxjs from 'mux.js';

/** Transmuxa segmentos MPEG-TS a un único MP4 (fMP4) con mux.js. Lanza si no produce datos. */
export function transmuxTsToMp4(segments: Uint8Array[]): Uint8Array[] {
  const transmuxer = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: true });
  const out: Uint8Array[] = [];
  let hasInit = false;
  transmuxer.on('data', (seg) => {
    if (!hasInit) {
      out.push(seg.initSegment);
      hasInit = true;
    }
    out.push(seg.data);
  });
  for (const s of segments) transmuxer.push(s);
  transmuxer.flush();
  transmuxer.dispose();
  if (!hasInit) throw new Error('El transmux no produjo datos');
  return out;
}
