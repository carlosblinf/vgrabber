import {
  MAX_TITLE_LENGTH,
  MIN_TITLE_LENGTH,
  cleanText,
  pickTitle,
  selectorForHost,
  unionRect,
  type GenericContext,
  type PickResult,
  type PlayerArea,
  type Rect,
  type TextCandidate,
} from './player-title';
import { TITLE_SELECTORS } from './title-selectors';

/** Capa fina entre el DOM y la lógica pura de player-title.ts (sin tests: requiere un navegador). */

const INTERACTIVE_SELECTOR =
  'button, [role=button], input, select, textarea, option, label, a[role=button], [role=menu], [role=menuitem], [role=menubar], [role=listbox], [role=option], [role=slider], [role=tab], [role=tablist], [role=progressbar], nav, menu, [aria-hidden=true], script, style, noscript';
const INLINE_ONLY = 'span, b, strong, i, em, small, mark, abbr, time, br, sub, sup';
/** Máximo de elementos revisados por player, para no penalizar páginas pesadas. */
const MAX_SCANNED = 1500;
const MAX_CONTAINER_LEVELS = 8;

function toRect(r: DOMRect): Rect {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function isVisible(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return false;
  const s = getComputedStyle(el);
  return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0;
}

/** Texto propio del elemento: todo su contenido si solo tiene hijos en línea ("T1 · <span>E6</span>"), si no sus nodos de texto directos. */
function ownText(el: Element): string {
  if (!el.querySelector(`:scope > *:not(${INLINE_ONLY}), :scope > * *:not(${INLINE_ONLY})`)) return cleanText(el.textContent ?? '');
  let text = '';
  for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) text += n.textContent ?? '';
  return cleanText(text);
}

function textLike(text: string): boolean {
  return text.length >= MIN_TITLE_LENGTH && text.length <= MAX_TITLE_LENGTH;
}

function collectIn(root: Element): TextCandidate[] {
  const out: TextCandidate[] = [];
  const accepted = new Set<Element>();
  let scanned = 0;
  for (const el of root.querySelectorAll('*')) {
    if (++scanned > MAX_SCANNED) break;
    // Un descendiente de un elemento ya aceptado es un fragmento de su texto.
    let nested = false;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      if (accepted.has(p)) {
        nested = true;
        break;
      }
    }
    if (nested) continue;
    const text = ownText(el);
    if (!textLike(text)) continue;
    if (el.closest(INTERACTIVE_SELECTOR)) continue;
    if (!isVisible(el)) continue;
    const style = getComputedStyle(el);
    const role = el.getAttribute('role') ?? undefined;
    accepted.add(el);
    out.push({
      text,
      fontSize: parseFloat(style.fontSize) || 0,
      fontWeight: parseInt(style.fontWeight, 10) || 400,
      rect: toRect(el.getBoundingClientRect()),
      tag: el.tagName.toLowerCase(),
      ...(role ? { role } : {}),
    });
  }
  return out;
}

/** Ancestro más cercano al video que contenga algún texto candidato (el contenedor del player). */
function playerContainer(video: HTMLVideoElement): Element | null {
  let el: Element | null = video.parentElement;
  for (let i = 0; i < MAX_CONTAINER_LEVELS && el && el !== document.body && el !== document.documentElement; i++) {
    const hasText = [...el.querySelectorAll('*')].slice(0, 400).some((c) => c !== video && textLike(ownText(c)) && !c.closest(INTERACTIVE_SELECTOR));
    if (hasText) return el;
    el = el.parentElement;
  }
  return null;
}

function visibleVideos(): HTMLVideoElement[] {
  return [...document.querySelectorAll('video')].filter((v) => {
    const r = v.getBoundingClientRect();
    return r.width >= 160 && r.height >= 90 && isVisible(v);
  });
}

function collectPlayers(): PlayerArea[] {
  const players: PlayerArea[] = [];
  for (const video of visibleVideos()) {
    const container = playerContainer(video);
    if (!container) continue;
    const area = unionRect(toRect(video.getBoundingClientRect()), toRect(container.getBoundingClientRect()));
    players.push({ area, candidates: collectIn(container) });
  }
  return players;
}

function metaContent(selector: string): string | null {
  return document.querySelector<HTMLMetaElement>(selector)?.content ?? null;
}

function genericContext(): GenericContext {
  const siteNames = [metaContent('meta[property="og:site_name"]'), metaContent('meta[name="application-name"]')].filter((s): s is string => !!s);
  return { hosts: [location.host, location.hostname], siteNames };
}

function selectorText(): string | null {
  const selector = selectorForHost(location.host, TITLE_SELECTORS);
  if (!selector) return null;
  try {
    return document.querySelector(selector)?.textContent ?? null;
  } catch {
    return null; // selector CSS inválido en title-selectors.ts
  }
}

/** Lee el título de la página actual con la cadena de prioridad completa. */
export function detectPageTitle(): PickResult {
  return pickTitle({
    selectorText: selectorText(),
    players: collectPlayers(),
    ogTitle: metaContent('meta[property="og:title"]'),
    twitterTitle: metaContent('meta[name="twitter:title"]'),
    h1Texts: [...document.querySelectorAll('h1')].filter(isVisible).map((h) => h.textContent ?? ''),
    documentTitle: document.title,
    generic: genericContext(),
  });
}
