import { describe, expect, it } from 'vitest';
import { MEDIA_EXTENSIONS, composeFilename, defaultDirectBase, defaultHlsBase, directExtension, sanitizeBaseName, sanitizeFilename, suggestFilename } from './filename';

describe('directExtension (lista blanca)', () => {
  it('acepta extensiones de medio, también en mayúsculas', () => {
    expect(directExtension('https://example.com/x.MP4')).toBe('mp4');
    expect(directExtension('https://example.com/x.webm?t=1')).toBe('webm');
    expect(directExtension('https://example.com/x.flac', 'video/mp4')).toBe('flac');
  });
  it('nunca devuelve extensiones peligrosas o ajenas a la lista', () => {
    for (const ext of ['exe', 'hta', 'bat', 'scr', 'lnk', 'vbs', 'php', 'js', 'html']) {
      expect(directExtension(`https://example.com/x.${ext}`)).toBe('mp4');
      expect(directExtension(`https://example.com/x.${ext}`, 'video/webm')).toBe('webm');
    }
    expect(directExtension('https://example.com/v?f=a.exe')).toBe('mp4');
    expect(directExtension('https://example.com/x.mp4?x=.exe')).toBe('mp4');
  });
  it('deriva del Content-Type (con parámetros) cuando la URL no ayuda', () => {
    expect(directExtension('https://example.com/stream', 'video/webm')).toBe('webm');
    expect(directExtension('https://example.com/stream', 'video/mp4; codecs="avc1"')).toBe('mp4');
    expect(directExtension('https://example.com/stream', 'audio/mpeg')).toBe('mp3');
    expect(directExtension('https://example.com/stream', 'audio/x-wav')).toBe('wav');
    expect(directExtension('https://example.com/stream', 'video/x-matroska')).toBe('mkv');
    expect(directExtension('https://example.com/stream', 'text/html')).toBe('mp4');
    expect(directExtension('https://example.com/stream', null)).toBe('mp4');
  });
  it('el resultado siempre pertenece a la lista', () => {
    for (const u of ['https://example.com/a.exe', 'https://example.com/', 'no url']) {
      expect(MEDIA_EXTENSIONS).toContain(directExtension(u, 'application/x-evil'));
    }
    expect(suggestFilename('https://example.com/x.hta')).toBe('x.mp4');
  });
});

describe('saneado de caracteres invisibles', () => {
  it('elimina control, bidi, ancho cero y separadores de línea', () => {
    expect(sanitizeFilename('a\u0000b\u001fc\u007fd')).toBe('abcd');
    expect(sanitizeFilename('a\u0080b\u0085c\u009fd')).toBe('abcd');
    expect(sanitizeFilename('a\u061cb')).toBe('ab');
    expect(sanitizeFilename('a\u202ab\u202ec\u2066d\u2069e')).toBe('abcde');
    expect(sanitizeFilename('a\u200bb\u200fc\u2060d\ufeffe')).toBe('abcde');
    expect(sanitizeFilename('a\u2028b\u2029c')).toBe('abc');
  });
  it('RTL override no puede disfrazar una extensión', () => {
    const out = composeFilename('foo\u202egpj.exe', 'mp4');
    expect(out).toBe('foogpj.exe.mp4');
    expect(out).not.toMatch(/[\u202a-\u202e]/);
  });
  it('solo caracteres invisibles: nombre por defecto', () => {
    expect(composeFilename('\u200b\u202e\u0000\ufeff', 'mp4')).toBe('video.mp4');
    expect(composeFilename('\u200b', 'mp4', 'Mi video')).toBe('Mi video.mp4');
  });
});

describe('filename', () => {
  it('usa el nombre de la URL ignorando query string', () => {
    expect(suggestFilename('https://a.com/path/video.mp4?token=abc')).toBe('video.mp4');
  });
  it('decodifica y limpia caracteres inválidos', () => {
    expect(suggestFilename('https://a.com/a%3Fb%2Fc.mp4')).toBe('a_b_c.mp4');
    expect(sanitizeFilename('a<b>:"c|d?*')).toBe('a_b___c_d__');
  });
  it('usa el título si la URL no tiene nombre', () => {
    expect(suggestFilename('https://a.com/', 'Mi video: parte 1')).toBe('Mi video_ parte 1.mp4');
  });
  it('usa video por defecto', () => {
    expect(suggestFilename('https://a.com/')).toBe('video.mp4');
  });
});

describe('nombre editable', () => {
  it('saneado de caracteres inválidos', () => {
    expect(composeFilename('a/b:c*', 'mp4')).toBe('a_b_c_.mp4');
  });
  it('vacío o solo espacios/puntos usa el valor por defecto', () => {
    expect(composeFilename('   ', 'mp4', 'Mi video [720p]')).toBe('Mi video [720p].mp4');
    expect(composeFilename('...', 'mp4')).toBe('video.mp4');
    expect(sanitizeBaseName('', '')).toBe('video');
  });
  it('limita la longitud y no deja espacios/puntos finales', () => {
    const out = sanitizeFilename(`${'a'.repeat(119)}. b`);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out.endsWith('.')).toBe(false);
    expect(composeFilename('x'.repeat(500), 'mp4').length).toBe(120 + 4);
  });
  it('nombres reservados de Windows', () => {
    expect(composeFilename('CON', 'mp4')).toBe('_CON.mp4');
    expect(composeFilename('nul', 'mp4')).toBe('_nul.mp4');
    expect(composeFilename('com1.final', 'mp4')).toBe('_com1.final.mp4');
    expect(composeFilename('console', 'mp4')).toBe('console.mp4');
  });
  it('la extensión final es siempre la fija', () => {
    expect(composeFilename('virus.exe', 'mp4')).toBe('virus.exe.mp4');
    expect(composeFilename('peli.mp4', 'mp4')).toBe('peli.mp4');
    expect(composeFilename('peli.MP4.mp4', 'mp4')).toBe('peli.mp4');
    expect(composeFilename('peli.mp4', 'ts')).toBe('peli.mp4.ts');
  });
  it('HLS: un .mp4/.ts tecleado se descarta del nombre base', () => {
    expect(sanitizeBaseName('peli.mp4', 'x', ['mp4', 'ts'])).toBe('peli');
    expect(sanitizeBaseName('peli.ts', 'x', ['mp4', 'ts'])).toBe('peli');
    expect(composeFilename(sanitizeBaseName('peli.mp4', 'x', ['mp4', 'ts']), 'ts')).toBe('peli.ts');
  });
  it('nombre por defecto HLS con calidad', () => {
    expect(defaultHlsBase('Mi: video', '720p')).toBe('Mi_ video [720p]');
    expect(defaultHlsBase('', '720p')).toBe('video [720p]');
  });
});

describe('títulos del player', () => {
  const title = 'T1 · E6 · Título de ejemplo de un episodio';
  it('conserva tildes y el punto medio (válidos en Windows)', () => {
    expect(sanitizeFilename(title)).toBe(title);
    expect(defaultHlsBase(title, '720p')).toBe(`${title} [720p]`);
    expect(composeFilename(title, 'mp4')).toBe(`${title}.mp4`);
  });
  it('sustituye lo inválido de un título con dos puntos o barras', () => {
    expect(sanitizeFilename('T1: E6 / Final?')).toBe('T1_ E6 _ Final_');
  });
  it('directos: el título fiable manda sobre el nombre de la URL', () => {
    expect(defaultDirectBase('https://a.com/x/abc123.mp4', title)).toBe('abc123');
    expect(defaultDirectBase('https://a.com/x/abc123.mp4', title, true)).toBe(title);
    expect(defaultDirectBase('https://a.com/x/abc123.mp4', '', true)).toBe('abc123');
  });
});

describe('emojis en nombres de archivo', () => {
  it('quita el ✔️ del título de un episodio y no deja espacios dobles', () => {
    expect(sanitizeFilename('Against the Gods Episodio 18 ✔️ Subtitulado en Español | SeriesDonghua [1080p]')).toBe(
      'Against the Gods Episodio 18 Subtitulado en Español _ SeriesDonghua [1080p]',
    );
  });
  it('quita emojis sueltos, con variación, con tono de piel, banderas y teclas', () => {
    expect(sanitizeFilename('🔥 Estreno 🇪🇸 👍🏽 ✔ ❤️ 1️⃣')).toBe('Estreno 1');
  });
  it('conserva tildes, ñ, ©, ®, ™, dígitos, # y el punto medio', () => {
    expect(sanitizeFilename('Año 2 · Ep #5 © Estudio® Serie™')).toBe('Año 2 · Ep #5 © Estudio® Serie™');
  });
  it('un nombre que solo tenía emojis queda vacío (se usa el nombre por defecto)', () => {
    expect(sanitizeFilename('✔️🔥')).toBe('');
    expect(composeFilename('✔️🔥', 'mp4')).toBe('video.mp4');
  });
  it('también aplica a los nombres por defecto de HLS y a lo que teclea el usuario', () => {
    expect(defaultHlsBase('Mi serie ✔️ Ep 3', '1080p')).toBe('Mi serie Ep 3 [1080p]');
    expect(sanitizeBaseName('Mi ✔️ video', 'x')).toBe('Mi video');
  });
});
