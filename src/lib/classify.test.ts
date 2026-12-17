import { describe, expect, it } from 'vitest';
import { MIN_DIRECT_MEDIA_BYTES, classifyMedia, isHttpUrl, isTinyDirectMedia } from './classify';

describe('isHttpUrl', () => {
  it('acepta solo http y https', () => {
    expect(isHttpUrl('https://example.com/a.mp4')).toBe(true);
    expect(isHttpUrl('HTTP://example.com/a')).toBe(true);
  });
  it('rechaza el resto de esquemas y valores no válidos', () => {
    for (const u of ['javascript:alert(1)', 'data:video/mp4;base64,AAAA', 'file:///c:/a.mp4', 'chrome-extension://abc/a.mp4', 'ftp://example.com/a.mp4', 'blob:https://example.com/uuid', 'no es url', '']) {
      expect(isHttpUrl(u)).toBe(false);
    }
    expect(isHttpUrl(undefined)).toBe(false);
    expect(isHttpUrl(42)).toBe(false);
  });
});

describe('classifyMedia', () => {
  it('detecta mp4 por content-type', () => {
    expect(classifyMedia('https://a.com/stream?id=1', 'video/mp4')).toBe('direct');
    expect(classifyMedia('https://a.com/x', 'audio/mpeg; charset=x')).toBe('direct');
  });
  it('detecta m3u8 por extensión', () => {
    expect(classifyMedia('https://a.com/v/master.m3u8?token=1')).toBe('hls');
  });
  it('detecta hls y dash por content-type', () => {
    expect(classifyMedia('https://a.com/x', 'application/vnd.apple.mpegurl')).toBe('hls');
    expect(classifyMedia('https://a.com/x', 'application/dash+xml')).toBe('dash');
    expect(classifyMedia('https://a.com/m.mpd')).toBe('dash');
  });
  it('ignora segmentos', () => {
    expect(classifyMedia('https://a.com/seg1.ts', 'video/mp2t')).toBeNull();
    expect(classifyMedia('https://a.com/seg1.m4s?x=1', 'video/mp4')).toBeNull();
    expect(classifyMedia('https://a.com/x', 'video/mp2t')).toBeNull();
  });
  it('ignora lo que no es medio y esquemas no http', () => {
    expect(classifyMedia('https://a.com/page.html', 'text/html')).toBeNull();
    expect(classifyMedia('blob:https://a.com/uuid', 'video/mp4')).toBeNull();
  });
  it('detecta extensión directa con query string', () => {
    expect(classifyMedia('https://a.com/clip.WEBM?x=1.ts')).toBe('direct');
  });
});

describe('isTinyDirectMedia', () => {
  it('oculta DIRECT con tamaño conocido por debajo del límite', () => {
    expect(isTinyDirectMedia('direct', 800)).toBe(true);
    expect(isTinyDirectMedia('direct', MIN_DIRECT_MEDIA_BYTES - 1)).toBe(true);
  });
  it('muestra el recurso justo en el límite o por encima', () => {
    expect(isTinyDirectMedia('direct', MIN_DIRECT_MEDIA_BYTES)).toBe(false);
    expect(isTinyDirectMedia('direct', 5_000_000)).toBe(false);
  });
  it('muestra el recurso si el tamaño es desconocido', () => {
    expect(isTinyDirectMedia('direct', null)).toBe(false);
  });
  it('no afecta a HLS ni DASH', () => {
    expect(isTinyDirectMedia('hls', 100)).toBe(false);
    expect(isTinyDirectMedia('dash', 100)).toBe(false);
  });
});
