/**
 * Selectores CSS por sitio para leer el título del episodio/video, con prioridad sobre la heurística.
 * Clave: `host` (con puerto si lo tiene, p. ej. "192.0.2.10:8943") o solo el `hostname` ("example.com").
 * Valor: selector CSS del elemento cuyo texto es el título.
 *
 * Si la heurística falla en un sitio, inspecciona el elemento con el título en el player y añádelo aquí:
 *
 *   '192.0.2.10:8943': '.player-header .title',
 *   'www.ejemplo.com': 'h2[data-testid="episode-title"]',
 *
 * Vacío por defecto.
 */
export const TITLE_SELECTORS: Readonly<Record<string, string>> = {};
