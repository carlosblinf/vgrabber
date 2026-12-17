import { describe, expect, it } from 'vitest';
import { DRM_ERROR, LIVE_ERROR, errorInfo, mediaToInfo } from './hls';
import {
  HLS_MAX_ATTEMPTS,
  HLS_RETRY_DELAY_MS,
  HLS_RETRY_RESET_MS,
  isVisibleMedia,
  maskUrl,
  recordHlsFailure,
  shouldRetryHls,
  visibleCount,
} from './hls-visibility';
import type { HlsInfo, MediaItem } from './types';

function item(url: string, hls?: HlsInfo, hidden = false): MediaItem {
  return { url, kind: 'hls', contentType: null, size: null, pageTitle: '', pageUrl: '', timestamp: 0, ...(hls ? { hls } : {}), ...(hidden ? { hidden } : {}) };
}

const ok = mediaToInfo({ type: 'media', segments: [], initSegment: null, mediaSequence: 0, targetDuration: 4, totalDuration: 10, isFmp4: false }, 'https://a/x.m3u8');

describe('visibilidad', () => {
  it('fallida de red/HTTP/parseo queda oculta', () => {
    expect(isVisibleMedia(item('a', errorInfo('a', 'No se pudo leer la lista HLS.')))).toBe(false);
    expect(isVisibleMedia(item('a', errorInfo('a', 'No es una playlist HLS válida.', 'failed')))).toBe(false);
  });
  it('error sin tipo (datos antiguos) se trata como fallido', () => {
    const { errorKind: _k, ...legacy } = errorInfo('a', 'x');
    expect(isVisibleMedia(item('a', legacy))).toBe(false);
  });
  it('live y DRM siguen visibles con su motivo', () => {
    expect(isVisibleMedia(item('a', errorInfo('a', LIVE_ERROR, 'unsupported')))).toBe(true);
    expect(isVisibleMedia(item('b', errorInfo('b', DRM_ERROR, 'unsupported')))).toBe(true);
  });
  it('correctas y no HLS son visibles; las hidden no', () => {
    expect(isVisibleMedia(item('a', ok))).toBe(true);
    expect(isVisibleMedia({ ...item('d'), kind: 'direct' })).toBe(true);
    expect(isVisibleMedia(item('a', ok, true))).toBe(false);
  });
  it('el conteo del badge coincide con lo visible', () => {
    const items = [item('1', ok), item('2', errorInfo('2', 'x')), item('3', errorInfo('3', LIVE_ERROR, 'unsupported')), item('4', ok, true)];
    expect(visibleCount(items)).toBe(items.filter(isVisibleMedia).length);
    expect(visibleCount(items)).toBe(2);
  });
});

describe('maskUrl', () => {
  it('enmascara los valores de la query y el hash', () => {
    const out = maskUrl('https://cdn.x.com/v/master.m3u8?ps=SECRETO&st=abc123#frag');
    expect(out).toBe('https://cdn.x.com/v/master.m3u8?ps=***&st=***');
    expect(out).not.toContain('SECRETO');
  });
  it('sin query y url inválida', () => {
    expect(maskUrl('https://a.com/x.m3u8')).toBe('https://a.com/x.m3u8');
    expect(maskUrl('no es url')).toBe('(url inválida)');
  });
  it('enmascara segmentos de ruta largos que parecen tokens y conserva la extensión', () => {
    const token = 'aB3dE6gH9jK2mN5pQ8sT1vW4xYz';
    const out = maskUrl(`https://cdn.x.com/${token}/seg/${token}.m3u8?a=1`);
    expect(out).toBe('https://cdn.x.com/***/seg/***.m3u8?a=***');
    expect(out).not.toContain(token);
    expect(maskUrl('https://cdn.x.com/v/master.m3u8')).toBe('https://cdn.x.com/v/master.m3u8');
    expect(maskUrl('https://cdn.x.com/short-token-123/a.mp4')).toBe('https://cdn.x.com/short-token-123/a.mp4');
  });
});

describe('reintento acotado', () => {
  it('sin fallo previo se intenta', () => expect(shouldRetryHls(undefined, 0)).toBe(true));
  it('espera un mínimo entre intentos', () => {
    const f = recordHlsFailure(undefined, 1000);
    expect(shouldRetryHls(f, 1000 + HLS_RETRY_DELAY_MS - 1)).toBe(false);
    expect(shouldRetryHls(f, 1000 + HLS_RETRY_DELAY_MS)).toBe(true);
  });
  it('limita los intentos y luego se reinicia', () => {
    let f = recordHlsFailure(undefined, 0);
    for (let i = 1; i < HLS_MAX_ATTEMPTS; i++) f = recordHlsFailure(f, i * HLS_RETRY_DELAY_MS);
    const last = f.lastAt;
    expect(shouldRetryHls(f, last + HLS_RETRY_DELAY_MS)).toBe(false);
    expect(shouldRetryHls(f, last + HLS_RETRY_RESET_MS)).toBe(true);
    expect(recordHlsFailure(f, last + HLS_RETRY_RESET_MS).attempts).toBe(1);
  });
});
