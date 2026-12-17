/**
 * Sitios cuyos términos de uso prohíben la descarga (ADR-0005). Es el ÚNICO lugar donde se edita la lista.
 * Cada entrada cubre el dominio y sus subdominios (www.youtube.com, rr3---sn-x.googlevideo.com),
 * pero no dominios que solo terminan igual (notyoutube.com) ni youtube.com.evil.example.
 */
export const RESTRICTED_DOMAINS: readonly string[] = ['youtube.com', 'youtube-nocookie.com', 'youtu.be', 'googlevideo.com', 'ytimg.com'];

export const RESTRICTED_SITE_ERROR = 'Este sitio no está permitido (términos de uso del sitio)';

/** Normaliza un hostname: minúsculas y sin punto final. */
function normalizeHost(host: string): string {
  return host.toLowerCase().replace(/\.+$/, '');
}

export function isRestrictedHost(host: string): boolean {
  const h = normalizeHost(host);
  if (h === '') return false;
  return RESTRICTED_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

/** false ante URL inválida o esquema distinto de http/https. */
export function isRestrictedUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return isRestrictedHost(parsed.hostname);
}

/** El medio no debe guardarse ni ofrecerse si su URL o la de la pestaña de origen es restringida. */
export function shouldIgnoreMedia(mediaUrl: string, tabUrl: string | undefined): boolean {
  return isRestrictedUrl(mediaUrl) || (tabUrl !== undefined && isRestrictedUrl(tabUrl));
}
