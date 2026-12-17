/**
 * Detección del título real del episodio/video a partir de lo que muestra el player.
 * Módulo puro (sin DOM): el content script recoge candidatos y esta lógica los puntúa y decide.
 *
 * Prioridad: (1) selector por host, (2) heurística sobre el player, (3) og:title/twitter:title/h1,
 * (4) document.title. Los títulos genéricos (nombre del sitio/host) se descartan hasta el último paso.
 */

export type TitleSource = 'selector' | 'heuristic' | 'og' | 'h1' | 'document.title';

const TITLE_SOURCES: readonly string[] = ['selector', 'heuristic', 'og', 'h1', 'document.title'];

export function isTitleSource(value: unknown): value is TitleSource {
  return typeof value === 'string' && TITLE_SOURCES.includes(value);
}

export interface PageTitleInfo {
  title: string;
  source: TitleSource;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Elemento de texto visible encontrado dentro del player (ya filtrado por visibilidad en el DOM). */
export interface TextCandidate {
  text: string;
  /** Tamaño de fuente en px. */
  fontSize: number;
  /** Grosor de fuente (400 normal, 700 negrita). */
  fontWeight: number;
  rect: Rect;
  /** Nombre de etiqueta en minúsculas. */
  tag: string;
  role?: string;
  /** Dentro de un botón, input, menú, slider... */
  interactive?: boolean;
  ariaHidden?: boolean;
}

export interface ScoredCandidate {
  text: string;
  score: number;
}

export const MIN_TITLE_LENGTH = 3;
export const MAX_TITLE_LENGTH = 150;

const NON_TITLE_TAGS = new Set(['button', 'input', 'select', 'textarea', 'option', 'label', 'nav', 'menu', 'script', 'style', 'noscript']);
const NON_TITLE_ROLES = new Set(['button', 'menu', 'menuitem', 'menubar', 'listbox', 'option', 'slider', 'tab', 'tablist', 'progressbar', 'switch', 'checkbox', 'radio', 'combobox', 'tooltip']);

/** Frases de controles del player (ES/EN), sin tildes y en minúsculas. */
const CONTROL_PHRASES = [
  'calidad', 'velocidad', 'audio', 'subtitulos', 'audio y subtitulos', 'idioma', 'configuracion', 'ajustes', 'pantalla completa',
  'siguiente', 'siguiente episodio', 'anterior', 'episodio anterior', 'omitir', 'omitir intro', 'omitir introduccion', 'saltar intro',
  'reproducir', 'pausar', 'pausa', 'silenciar', 'volumen', 'cerrar', 'volver', 'atras', 'compartir', 'ver ahora', 'en vivo', 'auto',
  'quality', 'speed', 'playback speed', 'audio and subtitles', 'subtitles', 'captions', 'language', 'settings', 'fullscreen', 'full screen',
  'next', 'next episode', 'previous', 'previous episode', 'skip', 'skip intro', 'play', 'pause', 'mute', 'unmute', 'volume', 'close',
  'back', 'share', 'live', 'off', 'normal',
];

const TIME_RE = /^[-+]?\d{1,3}(:\d{2}){1,2}(\s*\/\s*[-+]?\d{1,3}(:\d{2}){1,2})?$/;
const NUMERIC_RE = /^[\d\s.,:%x/+-]+$/;

/** Minúsculas, sin tildes ni signos, espacios colapsados. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** El texto parece un control del player (calidad, tiempo, "Siguiente episodio"...), no un título. */
export function isControlText(text: string): boolean {
  const t = text.trim();
  if (TIME_RE.test(t) || NUMERIC_RE.test(t)) return true;
  const n = normalizeText(t);
  if (n === '') return true;
  return CONTROL_PHRASES.some((p) => n === p || (n.length <= 40 && n.startsWith(`${p} `) && isShortControlTail(n, p)));
}

/** "Siguiente episodio 2", "Calidad 720p": frase de control más un resto corto con números. */
function isShortControlTail(n: string, phrase: string): boolean {
  const rest = n.slice(phrase.length).trim();
  return rest.split(' ').length <= 2 && rest.length <= 12 && /\d/.test(rest);
}

/** Colapsa espacios y recorta. */
export function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export interface GenericContext {
  /** host con puerto y hostname, p. ej. ["192.0.2.10:8943", "192.0.2.10"]. */
  hosts: string[];
  /** Nombres del sitio conocidos (og:site_name, application-name...). */
  siteNames: string[];
}

/** El título es genérico (nombre del sitio/host) o demasiado corto para ser un título de episodio. */
export function isGenericTitle(title: string, ctx: GenericContext): boolean {
  const t = normalizeText(title);
  if (t.length < MIN_TITLE_LENGTH) return true;
  const names = [...ctx.siteNames, ...ctx.hosts].map(normalizeText);
  for (const h of ctx.hosts) {
    const labels = h.split(':')[0]?.split('.') ?? [];
    // "www.exampleplay.com" -> "exampleplay"
    const main = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
    if (main) names.push(normalizeText(main));
  }
  return names.some((n) => n !== '' && n === t);
}

/** Selector configurado para este host (con o sin puerto). */
export function selectorForHost(host: string, map: Readonly<Record<string, string>>): string | undefined {
  const hostname = host.split(':')[0] ?? host;
  return map[host] ?? map[hostname];
}

function rectCenter(r: Rect): { x: number; y: number } {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function contains(outer: Rect, x: number, y: number): boolean {
  return x >= outer.left && x <= outer.left + outer.width && y >= outer.top && y <= outer.top + outer.height;
}

export function unionRect(a: Rect, b: Rect): Rect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  const right = Math.max(a.left + a.width, b.left + b.width);
  const bottom = Math.max(a.top + a.height, b.top + b.height);
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Puntúa los candidatos de texto de un player. `area` = video unido al contenedor del player.
 * Solo cuentan los textos de 3-150 caracteres, no interactivos/ocultos, que no sean controles y cuyo
 * centro caiga en el cuarto superior del área. Puntuación: tamaño de fuente (+2 si negrita) más hasta
 * 1.5 puntos por cercanía al borde superior (desempate). Devuelve de mayor a menor puntuación.
 */
export function scoreCandidates(candidates: readonly TextCandidate[], area: Rect, ctx: GenericContext): ScoredCandidate[] {
  const quarter = area.top + area.height / 4;
  const scored: ScoredCandidate[] = [];
  for (const c of candidates) {
    const text = cleanText(c.text);
    if (text.length < MIN_TITLE_LENGTH || text.length > MAX_TITLE_LENGTH) continue;
    if (c.interactive || c.ariaHidden || NON_TITLE_TAGS.has(c.tag) || (c.role && NON_TITLE_ROLES.has(c.role))) continue;
    if (c.rect.width <= 0 || c.rect.height <= 0 || c.fontSize <= 0) continue;
    const { x, y } = rectCenter(c.rect);
    if (!contains(area, x, y) || y > quarter) continue;
    if (isControlText(text) || isGenericTitle(text, ctx)) continue;
    const closeness = area.height > 0 ? Math.max(0, 1 - (y - area.top) / (area.height / 4)) : 0;
    const score = c.fontSize + (c.fontWeight >= 600 ? 2 : 0) + closeness * 1.5;
    scored.push({ text, score: Math.round(score * 100) / 100 });
  }
  return scored.sort((a, b) => b.score - a.score);
}

export interface PlayerArea {
  /** Área (video + contenedor) y candidatos que contiene. */
  area: Rect;
  candidates: TextCandidate[];
}

export interface PickInput {
  /** Texto del elemento del selector por host, si hay selector configurado y existe. */
  selectorText?: string | null;
  /** Un elemento por cada <video> visible. */
  players: readonly PlayerArea[];
  ogTitle?: string | null;
  twitterTitle?: string | null;
  /** Textos de los <h1> visibles, en orden del documento. */
  h1Texts?: readonly string[];
  documentTitle: string;
  generic: GenericContext;
}

export interface PickResult extends PageTitleInfo {
  /** Los 3 mejores candidatos de la heurística (diagnóstico). */
  top: ScoredCandidate[];
}

function usable(text: string | null | undefined, generic: GenericContext): string | null {
  const t = cleanText(text ?? '');
  if (t.length < MIN_TITLE_LENGTH || t.length > MAX_TITLE_LENGTH * 2) return null;
  return isGenericTitle(t, generic) ? null : t;
}

/** Elige el mejor título siguiendo la cadena de prioridad. */
export function pickTitle(input: PickInput): PickResult {
  const { generic } = input;
  const all = input.players.flatMap((p) => scoreCandidates(p.candidates, p.area, generic)).sort((a, b) => b.score - a.score);
  const top = all.slice(0, 3);

  const fromSelector = usable(input.selectorText, generic);
  if (fromSelector) return { title: fromSelector, source: 'selector', top };

  const best = all[0];
  if (best) return { title: best.text, source: 'heuristic', top };

  const og = usable(input.ogTitle, generic) ?? usable(input.twitterTitle, generic);
  if (og) return { title: og, source: 'og', top };

  for (const h of input.h1Texts ?? []) {
    const t = usable(h, generic);
    if (t) return { title: t, source: 'h1', top };
  }

  return { title: cleanText(input.documentTitle), source: 'document.title', top };
}

/** Las fuentes fiables describen el contenido concreto; og/h1/document.title suelen ser del sitio. */
export function isStrongSource(source: TitleSource): boolean {
  return source === 'selector' || source === 'heuristic';
}

export function sameTitle(a: PageTitleInfo | null | undefined, b: PageTitleInfo | null | undefined): boolean {
  return a?.title === b?.title && a?.source === b?.source;
}
