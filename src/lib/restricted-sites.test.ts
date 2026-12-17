import { describe, expect, it } from 'vitest';
import { isRestrictedHost, isRestrictedUrl, shouldIgnoreMedia } from './restricted-sites';

describe('isRestrictedUrl', () => {
  it('cubre el dominio exacto y subdominios', () => {
    expect(isRestrictedUrl('https://youtube.com/watch?v=x')).toBe(true);
    expect(isRestrictedUrl('https://www.youtube.com/watch?v=x')).toBe(true);
    expect(isRestrictedUrl('https://m.youtube.com/')).toBe(true);
    expect(isRestrictedUrl('https://rr3---sn-x.googlevideo.com/videoplayback')).toBe(true);
    expect(isRestrictedUrl('https://i.ytimg.com/vi/x.jpg')).toBe(true);
    expect(isRestrictedUrl('https://www.youtube-nocookie.com/embed/x')).toBe(true);
    expect(isRestrictedUrl('https://youtu.be/x')).toBe(true);
  });

  it('ignora mayúsculas, puerto, credenciales y punto final', () => {
    expect(isRestrictedUrl('https://WWW.YouTube.COM/')).toBe(true);
    expect(isRestrictedUrl('https://youtube.com:8443/')).toBe(true);
    expect(isRestrictedUrl('https://user:pass@youtube.com/')).toBe(true);
    expect(isRestrictedUrl('https://youtube.com./')).toBe(true);
  });

  it('no cubre dominios que solo terminan igual', () => {
    expect(isRestrictedUrl('https://notyoutube.com/')).toBe(false);
    expect(isRestrictedUrl('https://youtube.com.evil.example/')).toBe(false);
    expect(isRestrictedUrl('https://evilgooglevideo.com/')).toBe(false);
    expect(isRestrictedUrl('https://example.com/?u=youtube.com')).toBe(false);
  });

  it('false ante URL inválida o esquema no http/https', () => {
    expect(isRestrictedUrl('')).toBe(false);
    expect(isRestrictedUrl('no es una url')).toBe(false);
    expect(isRestrictedUrl('chrome://youtube.com/')).toBe(false);
    expect(isRestrictedUrl('file:///youtube.com/a.mp4')).toBe(false);
  });
});

describe('isRestrictedHost', () => {
  it('compara hostnames', () => {
    expect(isRestrictedHost('youtu.be')).toBe(true);
    expect(isRestrictedHost('Sub.GoogleVideo.com.')).toBe(true);
    expect(isRestrictedHost('example.com')).toBe(false);
    expect(isRestrictedHost('')).toBe(false);
  });
});

describe('shouldIgnoreMedia', () => {
  it('ignora si el medio es restringido', () => {
    expect(shouldIgnoreMedia('https://rr1.googlevideo.com/videoplayback', 'https://example.com/')).toBe(true);
  });
  it('ignora si la pestaña es restringida', () => {
    expect(shouldIgnoreMedia('https://cdn.example.com/a.mp4', 'https://www.youtube.com/watch?v=x')).toBe(true);
  });
  it('permite si ambos son válidos o no hay URL de pestaña', () => {
    expect(shouldIgnoreMedia('https://cdn.example.com/a.mp4', 'https://example.com/')).toBe(false);
    expect(shouldIgnoreMedia('https://cdn.example.com/a.mp4', undefined)).toBe(false);
  });
});
