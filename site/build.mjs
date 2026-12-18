// Static site generator for GitHub Pages. Zero dependencies. Usage: node site/build.mjs
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml, markdownToHtml } from './markdown.mjs';

const CONTACT_EMAIL = 'carlosblinf@gmail.com';
const REPO_URL =
  process.env.REPO_URL ||
  (process.env.GITHUB_REPOSITORY ? `https://github.com/${process.env.GITHUB_REPOSITORY}` : '');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'site', 'dist');

function page({ lang, title, css, body, assets = css.replace(/style\.css$/, '') }) {
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="${assets}icon.svg" type="image/svg+xml">
<link rel="icon" href="${assets}favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="${assets}apple-touch-icon.png">
<link rel="stylesheet" href="${css}">
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

function write(rel, content) {
  const file = join(dist, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

write('style.css', readFileSync(join(root, 'site', 'style.css')));
write('.nojekyll', '');

const assets = [
  ['store/icon.svg', 'icon.svg'],
  ['public/icon/32.png', 'favicon-32.png'],
  ['public/icon/128.png', 'apple-touch-icon.png'],
];
for (const [src, out] of assets) {
  const srcFile = join(root, src);
  if (!existsSync(srcFile)) throw new Error(`Missing input: ${src}`);
  write(out, readFileSync(srcFile));
}

const repoLink = REPO_URL ? `<li><a href="${escapeHtml(REPO_URL)}">Código fuente / Source code</a></li>\n` : '';
write(
  'index.html',
  page({
    lang: 'es',
    title: 'Video Grabber',
    css: 'style.css',
    body: `<div class="brand"><img src="icon.svg" alt="" width="64" height="64"><h1>Video Grabber</h1></div>
<p>Video Grabber detecta y descarga los videos y audios de la pestaña actual de Chrome. Todo ocurre de forma local en tu navegador, sin servidores propios ni telemetría.</p>
<ul class="links">
<li><a href="privacy/">Política de privacidad</a></li>
<li><a href="privacy/en/">Privacy policy (English)</a></li>
${repoLink}<li><a href="mailto:${escapeHtml(CONTACT_EMAIL)}">Contacto: ${escapeHtml(CONTACT_EMAIL)}</a></li>
</ul>`,
  }),
);

const policies = [
  { src: 'docs/privacy-policy.md', out: 'privacy/index.html', lang: 'es', css: '../style.css', title: 'Política de privacidad — Video Grabber', other: ['en/', 'English version'], home: ['../', 'Inicio'] },
  { src: 'docs/privacy-policy.en.md', out: 'privacy/en/index.html', lang: 'en', css: '../../style.css', title: 'Privacy policy — Video Grabber', other: ['../', 'Versión en español'], home: ['../../', 'Home'] },
];

for (const p of policies) {
  const srcFile = join(root, p.src);
  if (!existsSync(srcFile)) throw new Error(`Missing input: ${p.src}`);
  const nav = `<p class="lang"><a href="${p.home[0]}">${p.home[1]}</a> · <a href="${p.other[0]}">${p.other[1]}</a></p>`;
  write(p.out, page({ lang: p.lang, title: p.title, css: p.css, body: `${nav}\n${markdownToHtml(readFileSync(srcFile, 'utf8'))}` }));
}

console.log(`Site generated in ${dist}`);
