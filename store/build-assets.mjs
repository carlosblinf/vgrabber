#!/usr/bin/env node
/**
 * Genera los recursos gráficos de la ficha de la Chrome Web Store a partir de `store/icon.svg` y del popup real:
 *   - public/icon/{16,32,48,128}.png   (iconos del manifest; WXT los detecta solo)
 *   - store/out/screenshot-N.png       (1280x800)
 *   - store/out/promo-small-440x280.png y store/out/promo-marquee-1400x560.png
 * Sin dependencias: usa Chrome headless. Requiere `npm run build` previo (monta .output/chrome-mv3/popup.html
 * con un `chrome` simulado y datos ficticios de store/scenes.mjs).
 * Uso: node store/build-assets.mjs   (CHROME_PATH para indicar otro Chrome)
 */
import { spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenes } from './scenes.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (!chromePath) throw new Error('No se encontró Chrome: define CHROME_PATH.');
const build = join(root, '.output', 'chrome-mv3');
if (!existsSync(join(build, 'popup.html'))) throw new Error('Falta .output/chrome-mv3: ejecuta `npm run build` primero.');

const stage = join(tmpdir(), `vg-store-${process.pid}`);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(build, stage, { recursive: true });
const outDir = join(root, 'store', 'out');
const iconDir = join(root, 'public', 'icon');
mkdirSync(outDir, { recursive: true });
mkdirSync(iconDir, { recursive: true });
const svg = readFileSync(join(root, 'store', 'icon.svg'), 'utf8').replace(/<\?xml[^>]*>/, '').replace(/\s+/g, ' ');

// 1. Popup real con `chrome` simulado, una página por escena.
const popupHtml = readFileSync(join(build, 'popup.html'), 'utf8');
for (const [name, s] of Object.entries(scenes)) {
  const stub = `<script>
    const S = ${JSON.stringify(s)};
    window.chrome = {
      runtime: {
        sendMessage: async (m) => m.type === 'getMedia'
          ? { ok: true, items: S.items, blobDetected: false, pageTitle: { title: 'Documental de ejemplo - Episodio 3', source: 'player' }, tabId: 1 }
          : m.type === 'getDownloads' ? { ok: true, downloads: S.downloads } : { ok: true },
        onMessage: { addListener() {}, removeListener() {} },
      },
      tabs: { query: async () => [{ id: 1, url: 'https://example.org/documental/episodio-3' }] },
      storage: { session: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    };
    if (S.clickEdit) setTimeout(() => document.querySelector('button[aria-label="Editar nombre"]')?.click(), 400);
  </script>`;
  writeFileSync(join(stage, `popup-${name}.html`), popupHtml.replace('<head>', `<head>${stub}`));
}

const gradient = 'linear-gradient(135deg,#0b2f6b 0%,#1457c9 60%,#3b8cff 100%)';
const base = `html,body{margin:0;overflow:hidden;background:#0b2f6b}body{font-family:"Segoe UI",system-ui,sans-serif;color:#fff}.wrap{background:${gradient}}`;
const logo = (px) => `<span style="display:inline-block;width:${px}px;height:${px}px">${svg.replace('width="128" height="128"', `width="${px}" height="${px}"`)}</span>`;

let n = 0;
for (const [name, s] of Object.entries(scenes)) {
  n++;
  writeFileSync(join(stage, `shot-${n}.html`), `<!doctype html><meta charset="utf-8"><style>${base}
    .wrap{position:relative;width:1280px;height:800px;overflow:hidden}
    .brand{position:absolute;left:80px;top:64px;display:flex;align-items:center;gap:14px;font-size:26px;font-weight:600}
    h1{position:absolute;left:80px;top:230px;width:500px;margin:0;font-size:54px;line-height:1.14;font-weight:700;letter-spacing:-1px}
    p{position:absolute;left:80px;top:410px;width:480px;margin:0;font-size:26px;line-height:1.4;opacity:.9}
    .card{position:absolute;right:110px;top:${Math.round((800 - s.height * 1.5) / 2)}px;width:540px;height:${s.height * 1.5}px;border-radius:22px;background:#fff;box-shadow:0 30px 80px rgba(0,0,0,.45);overflow:hidden}
    iframe{border:0;width:360px;height:${s.height}px;transform:scale(1.5);transform-origin:0 0}
  </style><div class="wrap">
    <div class="brand">${logo(44)}Video Grabber</div>
    <h1>${s.caption.join('<br>')}</h1><p>${s.sub}</p>
    <div class="card"><iframe src="popup-${name}.html"></iframe></div>
  </div>`);
}
writeFileSync(join(stage, 'promo-small.html'), `<!doctype html><meta charset="utf-8"><style>${base}
  .wrap{width:440px;height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center}
  b{font-size:38px;letter-spacing:-.5px}span.t{font-size:16px;opacity:.9;max-width:400px;line-height:1.35}</style>
  <div class="wrap">${logo(96)}<b>Video Grabber</b><span class="t">Guarda los videos y audios que ya estás viendo</span></div>`);
writeFileSync(join(stage, 'promo-marquee.html'), `<!doctype html><meta charset="utf-8"><style>${base}
  .wrap{width:1400px;height:560px;display:flex;align-items:center;justify-content:center;gap:48px}
  b{display:block;font-size:84px;letter-spacing:-2px}span.t{display:block;font-size:34px;opacity:.9;margin-top:10px}</style>
  <div class="wrap">${logo(220)}<div><b>Video Grabber</b><span class="t">Guarda los videos y audios que ya estás viendo</span></div></div>`);
for (const px of [16, 32, 48, 128]) {
  writeFileSync(join(stage, `icon-${px}.html`), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}svg{display:block;width:${px}px;height:${px}px}</style>${svg}`);
}

// 2. Servidor estático mínimo (loopback) para que el iframe del popup cargue sus módulos.
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const server = createServer((req, res) => {
  const path = join(stage, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!path.startsWith(stage) || !existsSync(path)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;

// Chrome headless con depuración remota (CDP): el viewport se fija con Emulation.setDeviceMetricsOverride, porque con
// --screenshot el área visible es menor que --window-size y el contenido no queda del tamaño pedido.
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${join(stage, 'profile')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((ok, fail) => {
  let buf = '';
  chrome.stderr.on('data', (d) => {
    buf += d;
    const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
    if (m) ok(m[1]);
  });
  chrome.on('exit', () => fail(new Error('Chrome terminó antes de tiempo')));
  setTimeout(() => fail(new Error('Chrome no abrió el puerto de depuración')), 30000);
});
const ws = new WebSocket(wsUrl);
await new Promise((ok) => ws.addEventListener('open', ok, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.fail(new Error(m.error.message)); else p.ok(m.result);
  } else listeners.forEach((l) => l(m));
});
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
  const id = ++nextId;
  pending.set(id, { ok, fail });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

async function shot(page, w, h, out, { transparent = false } = {}) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, sessionId);
  if (transparent) await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, sessionId);
  await send('Page.enable', {}, sessionId);
  const loaded = new Promise((ok) => listeners.push((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') ok(); }));
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/${page}` }, sessionId);
  await loaded;
  await sleep(1000); // React monta el popup y se resuelven los mensajes simulados
  const { data } = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: w, height: h, scale: 1 } }, sessionId);
  writeFileSync(out, Buffer.from(data, 'base64'));
  await send('Target.closeTarget', { targetId });
}

try {
  for (const px of [16, 32, 48, 128]) await shot(`icon-${px}.html`, px, px, join(iconDir, `${px}.png`), { transparent: true });
  for (let i = 1; i <= n; i++) await shot(`shot-${i}.html`, 1280, 800, join(outDir, `screenshot-${i}.png`));
  await shot('promo-small.html', 440, 280, join(outDir, 'promo-small-440x280.png'));
  await shot('promo-marquee.html', 1400, 560, join(outDir, 'promo-marquee-1400x560.png'));
  copyFileSync(join(iconDir, '128.png'), join(outDir, 'icon-128.png'));
  console.log(`Listo: iconos en public/icon y recursos de la ficha en store/out (${n} capturas).`);
} finally {
  ws.close();
  chrome.kill();
  server.close();
  await sleep(500);
  rmSync(stage, { recursive: true, force: true });
}
