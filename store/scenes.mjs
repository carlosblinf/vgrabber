// Datos de ejemplo (ficticios) para las capturas de la ficha. Nada de sitios ni títulos reales.
const now = Date.now();
const hlsMedia = {
  url: 'https://cdn.example.com/video/episodio-3/master.m3u8',
  kind: 'hls',
  contentType: 'application/vnd.apple.mpegurl',
  size: null,
  pageTitle: 'Documental de ejemplo - Episodio 3',
  pageUrl: 'https://example.org/documental/episodio-3',
  timestamp: now,
  hls: {
    role: 'master',
    durationSec: 1452,
    childUrls: [],
    variants: [
      { url: 'https://cdn.example.com/video/episodio-3/1080.m3u8', bandwidth: 6200000, resolution: '1920x1080', height: 1080, label: '1080p', separateAudio: true, audioUrl: 'https://cdn.example.com/video/episodio-3/audio.m3u8', audioLabel: 'Español' },
      { url: 'https://cdn.example.com/video/episodio-3/720.m3u8', bandwidth: 3100000, resolution: '1280x720', height: 720, label: '720p', separateAudio: true, audioUrl: 'https://cdn.example.com/video/episodio-3/audio.m3u8', audioLabel: 'Español' },
      { url: 'https://cdn.example.com/video/episodio-3/480.m3u8', bandwidth: 1400000, resolution: '854x480', height: 410, label: '480p', separateAudio: true, audioUrl: 'https://cdn.example.com/video/episodio-3/audio.m3u8', audioLabel: 'Español' },
    ],
  },
};
const directMedia = {
  url: 'https://media.example.com/clips/entrevista-completa.mp4',
  kind: 'direct',
  contentType: 'video/mp4',
  size: 148_000_000,
  pageTitle: 'Documental de ejemplo - Episodio 3',
  pageUrl: 'https://example.org/documental/episodio-3',
  timestamp: now - 1000,
};
const dl = (o) => ({
  kind: 'hls', mediaId: hlsMedia.url, sourceUrl: hlsMedia.hls.variants[0].url, quality: '', status: 'downloading', queuedAt: now - 60000,
  segmentsDone: 0, segmentsTotal: 0, bytes: 0, speed: 0, separateAudio: false, startedAt: now - 60000, createdAt: now - 60000, ...o,
});
export const scenes = {
  detect: {
    height: 250,
    caption: ['Detecta los videos de la pestaña actual'],
    sub: 'Elige la calidad, cambia el nombre y descarga. Todo ocurre en tu navegador.',
    items: [hlsMedia, directMedia],
    downloads: [],
  },
  progress: {
    height: 410,
    caption: ['Hasta 3 descargas a la vez, en paralelo'],
    sub: 'Pausa, reanuda o cancela. El audio y el video se unen en un solo MP4.',
    items: [],
    downloads: [
      dl({ id: 'd1', title: 'Documental de ejemplo - Episodio 3 [1080p]', quality: '1080p', status: 'downloading', segmentsDone: 183, segmentsTotal: 291, bytes: 412_000_000, speed: 9_400_000 }),
      dl({ id: 'd2', kind: 'direct', title: 'Entrevista completa', status: 'paused', segmentsDone: 26, segmentsTotal: 71, bytes: 54_000_000, bytesTotal: 148_000_000, speed: 0 }),
      dl({ id: 'd3', title: 'Documental de ejemplo - Episodio 2 [720p]', quality: '720p', status: 'queued' }),
      dl({ id: 'd4', title: 'Documental de ejemplo - Episodio 1 [720p]', quality: '720p', status: 'completed', filename: 'Documental de ejemplo - Episodio 1 [720p].mp4', segmentsDone: 240, segmentsTotal: 240, bytes: 689_000_000 }),
    ],
  },
  rename: {
    height: 250,
    caption: ['Renombra antes de descargar'],
    sub: 'Solo cambia el nombre: la extensión la decide el tipo de archivo.',
    items: [hlsMedia],
    downloads: [],
    clickEdit: true,
  },
};
