# T-012 + T-014 — Sitios restringidos y permisos mínimos

- **Estado:** done (pendiente de prueba manual en Chrome)
- **Capa:** background / popup / manifest
- **Depende de:** ninguna
- **Feature / ADR:** [ADR-0005](../adr/0005-permisos-y-politica-de-contenido.md) (aceptada)

## Contexto
Para la Chrome Web Store (a) la extensión no debe ofrecer descargas en sitios cuyos términos las prohíben (YouTube) y (b) el manifest
debe pedir lo mínimo. Con `host_permissions: ['<all_urls>']` ya se leen `tab.url`/`tab.title`, y `chrome.tabs.get/query/sendMessage/onUpdated/onRemoved`
no requieren el permiso `tabs`; `activeTab` es redundante con `<all_urls>`.

## Criterios de aceptación

### T-014 — Permisos
- [ ] `wxt.config.ts`: `permissions` pasa a `['webRequest', 'downloads', 'storage', 'offscreen']`. `host_permissions` sin cambios (`<all_urls>`). No se añade ningún permiso nuevo.
- [ ] Verifica que no se usa ningún campo/API que dependa de `tabs`: el manifest generado (`.output/chrome-mv3/manifest.json`) lo confirma y `tab.url`/`tab.title` siguen funcionando por el host permission. Si encuentras un uso que sí lo necesite, **no lo quites**: detente y repórtalo.

### T-012 — Sitios restringidos
- [ ] Nuevo `src/lib/restricted-sites.ts` (puro, sin APIs de extensión) con la lista en una constante exportada y documentada (editable en un solo sitio): `youtube.com`, `youtube-nocookie.com`, `youtu.be`, `googlevideo.com`, `ytimg.com` (cada entrada cubre el dominio **y sus subdominios**: `www.youtube.com`, `m.youtube.com`, `rr3---sn-x.googlevideo.com`; **no** cubre dominios que solo terminan igual como `notyoutube.com` ni `youtube.com.evil.example`).
- [ ] `isRestrictedUrl(url: string): boolean` (false ante URL inválida o esquema no http/https; hostname en minúsculas, ignora puerto/credenciales/punto final) y `isRestrictedHost(host)`.
- [ ] Background: no se guarda ni se ofrece ningún medio cuando **la URL del medio** o **la URL de la pestaña** (`tab.url`) es restringida: aplica en el listener de `webRequest`, en `reportMedia` del content script y en el análisis de HLS. Un medio restringido que ya estuviera guardado en la pestaña se descarta al navegar (la limpieza existente por navegación basta; no hace falta migración).
- [ ] Defensa en profundidad: `startDownload`/arranque de descargas (HLS y directo) rechaza con error claro `Este sitio no está permitido (términos de uso del sitio)` si la URL del medio o la de la pestaña origen es restringida (no depende de que el popup lo oculte).
- [ ] Popup: si la pestaña activa es restringida, en lugar de la lista de medios muestra un aviso: «Video Grabber no detecta descargas en este sitio porque sus términos de uso las prohíben.» (la sección «Descargas» de otras pestañas sigue visible). Sin enlaces externos.
- [ ] Sin telemetría, sin permisos nuevos, sin red.

### Tests
- [ ] `restricted-sites.test.ts`: dominio exacto, subdominios, mayúsculas, puerto, `notyoutube.com`, `youtube.com.evil.example`, `evilgooglevideo.com`, URL inválida, `chrome://`, `file://`, `youtu.be`.
- [ ] Tests donde el cableado lo permita (funciones puras extraídas, p. ej. un `shouldIgnoreMedia(mediaUrl, tabUrl)` en `restricted-sites.ts`): medio restringido, pestaña restringida, ambos válidos.
- [ ] `npm run check && npm run build` en verde; manifest generado con exactamente `webRequest, downloads, storage, offscreen` y `<all_urls>`.

## Archivos permitidos
- `wxt.config.ts` (solo `permissions`)
- `src/lib/restricted-sites.ts`, `src/lib/restricted-sites.test.ts` (crear)
- `entrypoints/background.ts`, `entrypoints/popup/App.tsx`, `entrypoints/popup/style.css` (solo cableado y el aviso)
- `src/lib/types.ts` (solo si hace falta un campo mínimo)

## Fuera de alcance
- `optional_host_permissions`, iconos, política de privacidad, `docs/` y `BOARD.md` (los actualiza el arquitecto).

## Revisión
Reviewer (Opus), ronda 1: **APPROVED**, 0 bloqueantes. Arquitecto: `npm run check` (216 tests) y `npm run build` en verde; manifest con `webRequest, downloads, storage, offscreen` + `<all_urls>`. Aplicados tras la revisión: comprobar también `variant.audioUrl` en `startHls`, simplificar la condición de `startDirect`, ocultar el aviso blob/MSE en sitios restringidos. Resto de no bloqueantes: T-030 en el board. Falta probar en Chrome que `tab.url`/`tab.title` siguen llegando sin `tabs` y el aviso en YouTube.
