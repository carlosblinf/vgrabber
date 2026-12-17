import { detectPageTitle } from '@/src/lib/player-title-dom';
import { sameTitle } from '@/src/lib/player-title';
import type { ContentMessage, Message, PageTitleInfo, ReportedMedia } from '@/src/lib/types';

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    const reported = new Set<string>();
    let blobReported = false;

    function scan(): void {
      const items: ReportedMedia[] = [];
      let blobDetected = false;
      const elements = document.querySelectorAll<HTMLMediaElement | HTMLSourceElement>('video, audio, source');
      for (const el of elements) {
        const src = ('currentSrc' in el ? el.currentSrc : '') || el.src || el.getAttribute('src') || '';
        if (!src) continue;
        if (src.startsWith('blob:')) {
          blobDetected = true; // blob/MSE: necesita análisis de red
          continue;
        }
        if (!/^https?:/i.test(src) || reported.has(src)) continue;
        reported.add(src);
        items.push({ url: src, tagName: el.tagName.toLowerCase() });
      }
      const newBlob = blobDetected && !blobReported;
      if (newBlob) blobReported = true;
      if (items.length === 0 && !newBlob) return;
      const msg: Message = { type: 'reportMedia', items, blobDetected: newBlob };
      chrome.runtime.sendMessage(msg).catch(() => undefined);
    }

    // --- Título del episodio (player) ---------------------------------------------------------
    let lastTitle: PageTitleInfo | null = null;
    let lastHref = location.href;
    let lastTitleRun = 0;
    /** Mínimo entre lecturas completas: los players mutan el DOM cada segundo (contador de tiempo). */
    const TITLE_MIN_INTERVAL_MS = 1500;

    /** Lee el título; si cambió (o `force`), lo reporta al background. Devuelve el título detectado. */
    function checkTitle(force = false): PageTitleInfo {
      lastTitleRun = Date.now();
      const res = detectPageTitle();
      const info: PageTitleInfo = { title: res.title, source: res.source };
      if (force || !sameTitle(info, lastTitle)) {
        const changed = !sameTitle(info, lastTitle);
        lastTitle = info;
        if (changed) {
          // Diagnóstico: qué título se eligió, de dónde y los 3 mejores candidatos de la heurística.
          console.debug('[video-grabber] título:', info.title, '| fuente:', info.source, '| candidatos:', res.top);
        }
        const msg: Message = { type: 'pageTitle', ...info };
        chrome.runtime.sendMessage(msg).catch(() => undefined);
      }
      return info;
    }

    // Cambios de URL de la SPA. Un content script vive en un mundo aislado: parchear history.pushState
    // aquí no intercepta las llamadas de la página, así que se usan eventos (Navigation API, popstate,
    // hashchange) más una comparación de location.href en cada ciclo del observer y un intervalo lento.
    function onUrlMaybeChanged(): void {
      if (location.href === lastHref) return;
      lastHref = location.href;
      scheduleTitleCheck(300);
    }
    window.addEventListener('popstate', onUrlMaybeChanged);
    window.addEventListener('hashchange', onUrlMaybeChanged);
    const nav = (window as unknown as { navigation?: EventTarget }).navigation;
    nav?.addEventListener('currententrychange', onUrlMaybeChanged);
    setInterval(onUrlMaybeChanged, 1000);

    // Throttle (no debounce): con mutaciones continuas un debounce no dispararía nunca.
    let titleTimer: ReturnType<typeof setTimeout> | undefined;
    function scheduleTitleCheck(delay: number): void {
      if (titleTimer !== undefined) return;
      const wait = Math.max(delay, TITLE_MIN_INTERVAL_MS - (Date.now() - lastTitleRun));
      titleTimer = setTimeout(() => {
        titleTimer = undefined;
        checkTitle();
      }, wait);
    }

    // El popup pide el título justo al abrirse.
    chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
      const msg = raw as Partial<ContentMessage> | null;
      if (msg?.type !== 'detectPageTitle') return false;
      sendResponse({ ok: true, ...checkTitle(true) });
      return false;
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          scan();
        }, 500);
      }
      onUrlMaybeChanged();
      scheduleTitleCheck(1000);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src'] });
    scan();
    checkTitle();
  },
});
