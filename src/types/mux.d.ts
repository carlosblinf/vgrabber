// Declaración mínima de mux.js (no incluye tipos).
declare module 'mux.js' {
  interface TransmuxedSegment {
    initSegment: Uint8Array;
    data: Uint8Array;
  }
  class Transmuxer {
    constructor(options?: { keepOriginalTimestamps?: boolean; remux?: boolean });
    on(event: 'data', handler: (segment: TransmuxedSegment) => void): void;
    on(event: 'done', handler: () => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
    dispose(): void;
  }
  const muxjs: { mp4: { Transmuxer: typeof Transmuxer } };
  export default muxjs;
}
