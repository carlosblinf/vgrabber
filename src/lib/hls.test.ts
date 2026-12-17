import { describe, expect, it } from 'vitest';
import {
  HlsError,
  ivFromSequence,
  masterToInfo,
  parseAttributes,
  parseMasterPlaylist,
  parseMediaPlaylist,
  parsePlaylist,
  pickAudioRendition,
  urlsMatch,
} from './hls';

const BASE = 'https://cdn.example.com/video/master.m3u8';

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"
360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"
https://other.example.com/720/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
../hd/1080.m3u8?token=abc
`;

const MEDIA_TS = `#EXTM3U
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.5,
seg0.ts
#EXTINF:10.0,
/abs/seg1.ts
#EXTINF:4.5,
https://x.example.com/seg2.ts
#EXT-X-ENDLIST
`;

describe('parseAttributes', () => {
  it('respeta comas dentro de comillas', () => {
    expect(parseAttributes('BANDWIDTH=100,CODECS="a,b",NAME="x"')).toEqual({ BANDWIDTH: '100', CODECS: 'a,b', NAME: 'x' });
  });
});

describe('master playlist', () => {
  it('extrae 3 variantes y resuelve URIs', () => {
    const m = parseMasterPlaylist(MASTER, BASE);
    expect(m.variants).toHaveLength(3);
    expect(m.variants[0]?.url).toBe('https://cdn.example.com/video/360/index.m3u8');
    expect(m.variants[1]?.url).toBe('https://other.example.com/720/index.m3u8');
    expect(m.variants[2]?.url).toBe('https://cdn.example.com/hd/1080.m3u8?token=abc');
    expect(m.variants[1]?.bandwidth).toBe(2500000);
    expect(m.variants[1]?.resolution).toEqual({ width: 1280, height: 720 });
    expect(m.variants[0]?.codecs).toBe('avc1.4d401e,mp4a.40.2');
  });

  it('extrae renditions de audio y marca audio separado', () => {
    const text = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="es",LANGUAGE="es",URI="audio/es.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="en",URI="subs/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aud",SUBTITLES="sub"
v720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360
v360.m3u8
`;
    const m = parseMasterPlaylist(text, BASE);
    expect(m.renditions.map((r) => [r.type, r.url])).toEqual([
      ['AUDIO', 'https://cdn.example.com/video/audio/es.m3u8'],
      ['SUBTITLES', 'https://cdn.example.com/video/subs/en.m3u8'],
    ]);
    const info = masterToInfo(m, 120);
    expect(info.variants[0]?.label).toBe('720p');
    expect(info.variants[0]?.separateAudio).toBe(true);
    expect(info.variants[1]?.separateAudio).toBe(false);
    expect(info.childUrls).toContain('https://cdn.example.com/video/audio/es.m3u8');
    expect(info.durationSec).toBe(120);
  });

  it('ordena variantes de mayor a menor calidad', () => {
    const info = masterToInfo(parseMasterPlaylist(MASTER, BASE), null);
    expect(info.variants.map((v) => v.label)).toEqual(['1080p', '720p', '360p']);
  });

  it('parsePlaylist distingue master de media', () => {
    expect(parsePlaylist(MASTER, BASE).type).toBe('master');
    expect(parsePlaylist(MEDIA_TS, BASE).type).toBe('media');
  });
});

describe('media playlist', () => {
  it('parsea segmentos TS con URIs relativas, absolutas y duración total', () => {
    const p = parseMediaPlaylist(MEDIA_TS, 'https://cdn.example.com/video/360/index.m3u8');
    expect(p.segments.map((s) => s.url)).toEqual([
      'https://cdn.example.com/video/360/seg0.ts',
      'https://cdn.example.com/abs/seg1.ts',
      'https://x.example.com/seg2.ts',
    ]);
    expect(p.totalDuration).toBeCloseTo(24);
    expect(p.isFmp4).toBe(false);
    expect(p.initSegment).toBeNull();
    expect(p.targetDuration).toBe(10);
  });

  it('parsea fMP4 con EXT-X-MAP y BYTERANGE', () => {
    const text = `#EXTM3U
#EXT-X-MAP:URI="init.mp4",BYTERANGE="720@0"
#EXT-X-MEDIA-SEQUENCE:5
#EXTINF:4,
#EXT-X-BYTERANGE:1000@720
media.mp4
#EXTINF:4,
#EXT-X-BYTERANGE:2000
media.mp4
#EXT-X-ENDLIST`;
    const p = parseMediaPlaylist(text, 'https://h.example.com/a/p.m3u8');
    expect(p.isFmp4).toBe(true);
    expect(p.initSegment).toEqual({ url: 'https://h.example.com/a/init.mp4', byteRange: { offset: 0, length: 720 }, key: null });
    expect(p.segments[0]?.byteRange).toEqual({ offset: 720, length: 1000 });
    expect(p.segments[1]?.byteRange).toEqual({ offset: 1720, length: 2000 });
    expect(p.segments[1]?.sequence).toBe(6);
  });

  it('detecta fMP4 por extensión .m4s sin MAP', () => {
    const p = parseMediaPlaylist('#EXTM3U\n#EXTINF:2,\na.m4s\n#EXT-X-ENDLIST', 'https://h.example.com/p.m3u8');
    expect(p.isFmp4).toBe(true);
  });

  it('AES-128 con IV explícito', () => {
    const text = `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x000102030405060708090A0B0C0D0E0F
#EXTINF:4,
a.ts
#EXT-X-ENDLIST`;
    const p = parseMediaPlaylist(text, 'https://h.example.com/p.m3u8');
    const key = p.segments[0]?.key;
    expect(key?.uri).toBe('https://h.example.com/key.bin');
    expect(Array.from(key?.iv ?? [])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it('AES-128 sin IV deriva del media sequence; METHOD=NONE desactiva', () => {
    const text = `#EXTM3U
#EXT-X-MEDIA-SEQUENCE:258
#EXT-X-KEY:METHOD=AES-128,URI="k.bin"
#EXTINF:4,
a.ts
#EXT-X-KEY:METHOD=NONE
#EXTINF:4,
b.ts
#EXT-X-ENDLIST`;
    const p = parseMediaPlaylist(text, 'https://h.example.com/p.m3u8');
    const iv = p.segments[0]?.key?.iv;
    expect(iv?.[15]).toBe(2);
    expect(iv?.[14]).toBe(1);
    expect(p.segments[1]?.key).toBeNull();
    expect(Array.from(ivFromSequence(1)).at(-1)).toBe(1);
  });

  it('rechaza SAMPLE-AES / DRM con error claro', () => {
    const text = `#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x",KEYFORMAT="com.apple.streamingkeydelivery"
#EXTINF:4,
a.ts
#EXT-X-ENDLIST`;
    try {
      parseMediaPlaylist(text, 'https://h.example.com/p.m3u8');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(HlsError);
      expect((e as HlsError).code).toBe('protected');
      expect((e as HlsError).message).toContain('protegido');
    }
  });

  it('rechaza live (sin ENDLIST)', () => {
    const text = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\na.ts\n';
    try {
      parseMediaPlaylist(text, 'https://h.example.com/p.m3u8');
      expect.unreachable();
    } catch (e) {
      expect((e as HlsError).code).toBe('live');
    }
  });

  it('rechaza texto que no es HLS', () => {
    expect(() => parsePlaylist('<html></html>', BASE)).toThrow(HlsError);
  });
});

describe('urlsMatch', () => {
  it('ignora query y hash', () => {
    expect(urlsMatch('https://a.com/x/y.m3u8?t=1', 'https://a.com/x/y.m3u8#h')).toBe(true);
    expect(urlsMatch('https://a.com/x/y.m3u8', 'https://a.com/x/z.m3u8')).toBe(false);
  });
});

describe('selección de audio separado', () => {
  const master = (media: string[]): string => `#EXTM3U
${media.join('\n')}
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720,AUDIO="aud"
v720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=640x360
v360.m3u8
`;
  const audioOf = (media: string[]) => masterToInfo(parseMasterPlaylist(master(media), BASE), null).variants;

  it('prefiere DEFAULT=YES', () => {
    const v = audioOf([
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",AUTOSELECT=YES,URI="en.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Español",LANGUAGE="es",DEFAULT=YES,AUTOSELECT=YES,URI="es.m3u8"',
    ]);
    expect(v[0]?.audioUrl).toBe('https://cdn.example.com/video/es.m3u8');
    expect(v[0]?.audioLabel).toBe('Español');
    expect(v[0]?.separateAudio).toBe(true);
    expect(v[1]?.audioUrl).toBeNull();
    expect(v[1]?.separateAudio).toBe(false);
  });
  it('sin DEFAULT usa AUTOSELECT=YES', () => {
    const v = audioOf([
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="a",URI="a.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="b",AUTOSELECT=YES,URI="b.m3u8"',
    ]);
    expect(v[0]?.audioUrl).toBe('https://cdn.example.com/video/b.m3u8');
  });
  it('sin DEFAULT ni AUTOSELECT usa la primera', () => {
    const v = audioOf([
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="a",URI="a.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="b",URI="b.m3u8"',
    ]);
    expect(v[0]?.audioUrl).toBe('https://cdn.example.com/video/a.m3u8');
  });
  it('una rendición sin URI es audio embebido: audioUrl null y separateAudio false', () => {
    const v = audioOf(['#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="a",DEFAULT=YES']);
    expect(v[0]?.audioUrl).toBeNull();
    expect(v[0]?.separateAudio).toBe(false);
  });
  it('ignora rendiciones sin URI aunque sean DEFAULT si otra del grupo tiene URI', () => {
    const m = parseMasterPlaylist(
      master([
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="emb",DEFAULT=YES',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="sep",URI="s.m3u8"',
      ]),
      BASE,
    );
    expect(pickAudioRendition(m.renditions, 'aud')?.name).toBe('sep');
    expect(pickAudioRendition(m.renditions, 'otro')).toBeNull();
  });
});
