# Board de tareas

Fuente de verdad del trabajo. Lo actualiza el arquitecto-orquestador (o quien cierre la tarea).
Estados: `todo` → `in_progress` → `review` → `done` · `blocked` (escalar a la persona).
Plantilla de tarea: [TEMPLATE.md](TEMPLATE.md). Contexto del proyecto: [CLAUDE.md](../../CLAUDE.md).

> Variante liviana: las iteraciones pequeñas se registran aquí como una fila en **Hecho** sin archivo de tarea.
> Lo que toca contratos, permisos o la tienda lleva archivo `T-XXX-*.md` y revisión. Ver [harness.md](../harness.md#7-variante-liviana-la-que-se-usa-en-este-proyecto).

## Hecho

| ID | Tarea | Capa | Estado |
|---|---|---|---|
| T-001 | Scaffold WXT + React + TS: detección de medios (webRequest + content script), descarga directa, popup, tests (ADR-0001) | todas | done |
| T-002 | HLS: parser (master/media, fMP4, BYTERANGE, AES-128), agrupación en una entrada por video, selector de calidad, motor en offscreen, transmux TS→MP4 con `mux.js`, progreso y cancelar (ADR-0002, ADR-0003) | background / offscreen / popup | done |
| T-003 | Pausar/reanudar, cola de 3 descargas, limpiar terminadas, descarga directa por rangos con 3 hilos (ADR-0004) | background / offscreen / popup | done |
| T-004 | Renombrar antes de descargar (extensión fija, borradores, saneado) y ocultar HLS fallidos con diagnóstico | background / popup | done |
| T-005 | Título del episodio leído del player (heurística + selector por host) y campo de nombre plegable con icono de lápiz | content / popup | done |
| T-006 | Arnés de agentes (variante liviana), `CLAUDE.md`, docs, ADRs, board, guía de colaboración, CI, guía de publicación; repo sin datos privados | docs / repo | done |
| T-007 | Revisión independiente completa del código (agente `reviewer`, Opus, solo lectura). Veredicto **CHANGES_REQUESTED**: 3 bloqueantes y 15 no bloqueantes. Ver [hallazgos](#hallazgos-de-la-revisión-inicial-t-007) | todas | done |
| T-021 | Unir el audio HLS separado con el video (muxer fMP4 propio, sin dependencias; parche de samplerate HE-AAC para PotPlayer, ver ADR-0006) y ocultar segmentos `init.mp4` (< 50 KB) del listado | lib / offscreen / popup | done (pendiente de prueba en Chrome real) |
| T-012 | Lista de sitios restringidos (YouTube y dominios de Google Video): no se detecta ni se descarga, con aviso en el popup y rechazo en el background | background / popup | done (pendiente de prueba en Chrome real) |
| T-014 | Quitar los permisos `tabs` y `activeTab` (ADR-0005 aceptada) | manifest | done (pendiente de prueba en Chrome real) |
| T-011 | Iconos 16/32/48/128 en el manifest y recursos de la ficha (3 capturas 1280×800, tile 440×280, marquee 1400×560) generados con `store/build-assets.mjs` (Chrome headless, sin dependencias) | manifest / docs | done (diseño aprobado) |
| T-010a | Carrera de carga en frío del service worker: la lectura de `storage.session` se memoiza en `downloads.ts` y (por pestaña) en `media-store.ts`; tests con `chrome.storage` simulado | background | done |
| T-010b | Descargas colgadas y ciclo de vida: el offscreen responde `unknown`/`assembling`, motor perdido → error y cupo liberado, candado único para crear/cerrar el offscreen, timeout por petición (90 s), watchdog (180 s) con latidos de los motores | background / offscreen | done |
| T-010c | Extensión de archivo segura: lista blanca de medios o `Content-Type` (nunca `.exe`/`.hta`/`.php`), `reportMedia` solo `http(s)`, saneado de caracteres de control, bidi y ancho cero | background / lib | done |
| T-010d | Error HTTP 403 a mitad de un directo: diagnóstico enmascarado, bajada de hilos 3→2→1 con backoff, trozos conservados 10 min, botón **Reintentar** (solo pide lo que falta, con URL fresca si existe y el tamaño coincide), `maskUrl` también para tokens en la ruta | offscreen / popup | done |

## Backlog — antes de publicar en la Chrome Web Store

Orden recomendado. Detalle de la publicación: [chrome-web-store.md](../chrome-web-store.md).

| ID | Tarea | Capa | Estado | Depende de | Notas |
|---|---|---|---|---|---|
| T-013 | Publicar la política de privacidad en una URL pública y añadir correo de contacto | docs | doing | — | Política final es/en con correo y sitio estático (`site/`, `npm run site`, workflow `pages.yml`) listos. URL prevista: https://carlosblinf.github.io/vgrabber/privacy/. Falta: crear el repo público `carlosblinf/vgrabber`, subir, activar Pages (Source: GitHub Actions) y poner la URL en la ficha |
| T-015 | Tests del **cableado** de `background.ts` (handlers `engine*`, `checkStalls`, `launch`, `retryDownload`, `clearFinished`, `reconcile`) y de `offscreen/main.ts` (`run`, retención); atomicidad de lectura-escritura en los handlers con caché fría. Ya hay tests de media-store, protocolo del offscreen, `engine-events`, `watchdog` y los motores | background | todo | T-010a | Huecos listados en los hallazgos |
| T-016 | Internacionalización es/en con `chrome.i18n` (ficha y UI) | ui | todo | — | Opcional pero recomendable para audiencia pública |
| T-017 | Release 0.1.0: versión, CHANGELOG, `npm run zip`, probar el zip en un perfil limpio de Chrome, tag | repo | todo | T-010a…c, T-011…T-014 | Checklist en la guía de la tienda |
| T-018 | Endurecimiento (no bloqueantes de seguridad): validar `sender` por tipo de mensaje; solo `http(s)` en URIs de segmentos/claves/MAP de `hls.ts`; `try/catch` con `sendResponse` en los handlers async; pasar `tabId` desde el popup en vez de la pestaña activa; cancelar en Chrome si `downloads.resume` falla; **privacidad residual:** `hls.ts:100` ("URL inválida en la playlist: ${ref}") imprime la referencia en claro y `maskUrl` no cubre tokens con puntos (JWT), `~`, `,`, `%` o de menos de 24 caracteres; el saneado de nombres aún no cubre todos los caracteres invisibles | background / lib | todo | T-010b | Hallazgos 1, 2, 6, 7, 9 y no bloqueantes de la revisión de T-010 |
| T-019 | Rendimiento: filtrar `webRequest` por `types`; `addMedia` solo guarda si cambió algo; contador de generación por pestaña (evita resucitar estado tras `clearTab`); content script y título del player solo activos si hay `<video>` | background / content | todo | T-010a | Hallazgos 3, 4, 5, 11, 12 |
| T-028 | Limpiar `engineLive` huérfano: si el offscreen muere reteniendo trozos de un error reintentable, `engineReleased` nunca llega y `closeOffscreenIfIdle` deja de cerrar el offscreen en toda la sesión; `reconcile` debe tratar también `error` + `engineLive`. De paso: tras un sondeo pasajero fallido, `sourceUrl` guarda la URL nueva y nunca vuelve a la antigua | background | todo | — | No bloqueante 3 de la revisión de T-010 |
| T-029 | HLS reintentable: conservar los segmentos descargados ante un error reintentable y botón Reintentar (mismo mecanismo que los directos por rangos) | offscreen / popup | todo | T-010d | Hoy un error en HLS obliga a empezar de nuevo |
| T-030 | Revisión de T-012/T-014 (no bloqueantes): al navegar a `chrome://newtab` o `file://` sin acceso, `changeInfo.url` no llega y no se limpia el estado de la pestaña (limpiar también con `status === 'loading'` sin URL, comprobando SPA/recargas); `registerHls` pide la primera variante aunque sea restringida (solo lectura); no se comprueban los segmentos de un media playlist que apunten a un dominio restringido distinto (documentar como límite) | background | todo |

## Backlog — después de publicar

| ID | Tarea | Capa | Estado | Depende de | Notas |
|---|---|---|---|---|---|
| T-020 | `Referer`/`Origin`/cookies correctos con `declarativeNetRequest` para sitios que los exigen | background | todo | ADR | Hoy esos sitios pueden fallar con 403 |
| T-022 | Concurrencia por host, reintentos largos y `Retry-After` para servidores que transcodifican al vuelo (503) | offscreen | todo | — | Detectado con un servicio interno que respondía 503 |
| T-023 | Escritura en streaming a disco (OPFS / File System Access) para videos largos y pausas largas | offscreen | todo | ADR | Quita el límite de memoria del Blob |
| T-024 | Soporte DASH (`.mpd`) | offscreen | todo | T-021 | Hoy se detecta pero no se descarga |
| T-025 | Reanudar descargas tras reiniciar el navegador | background | todo | T-023 | |
| T-026 | Pruebas e2e con Playwright cargando la extensión | tests | todo | — | Hoy todo lo del navegador real es manual |
| T-027 | Port a Edge (mismo paquete) y a Firefox (sin `offscreen`: usar página de fondo) | todas | todo | ADR | |

## Hallazgos de la revisión inicial (T-007)

Revisor: agente `reviewer` (Opus), solo lectura, 2026-12-17. `tsc`, 93 tests y build pasan; no hay `eval` ni telemetría; el popup no tiene XSS.
**Veredicto: CHANGES_REQUESTED.** Lo marcado ✔ lo comprobó el arquitecto leyendo el código; el resto es del revisor y se verifica al abordarlo.

### Bloqueantes
1. ✔ **Carrera de carga en frío** (`downloads.ts:12-17`, `media-store.ts:17-24`): dos llamadas concurrentes hacen dos `storage.session.get` y la segunda pisa la caché. Se pierden medios, parches de descarga y se cuelan duplicados con doble clic. → T-010a ✔ **resuelto**.
2. **Descargas colgadas ocupando cupo**: `resume` sin comprobar que el motor existe (si el offscreen murió por OOM), `fetch` sin timeout, carrera en `closeOffscreenIfIdle`. → T-010b ✔ **resuelto**.
3. ✔ **La página controla la extensión del archivo** (`filename.ts:52`, `background.ts` `reportMedia`): un `<video src=".../x.hta">` se ofrece y guarda con esa extensión; `video.php` servido como mp4 se guarda como `.php`. → T-010c ✔ **resuelto**.

### No bloqueantes (por importancia)
| # | Hallazgo | Tarea |
|---|---|---|
| 1 | No se valida el remitente de los mensajes (cualquier content script podría mandar `engineFinished`, `startDirectDownload`…) | T-018 |
| 2 | URIs de segmentos/claves/MAP en `hls.ts` sin restringir a `http(s)` | T-018 |
| 3 | `webRequest.onResponseStarted` sin filtro `types`: despierta el service worker con cada petición | T-019 |
| 4 | `addMedia` guarda y pone el badge aunque nada cambie (peticiones Range repetidas) | T-019 |
| 5 | Estado que resucita para pestañas cerradas o documentos anteriores (sin contador de generación) | T-019 |
| 6 | Handlers async sin `try/catch`: si falla `storage`, nunca se llama a `sendResponse` y el popup queda en "Cargando…" | T-018 |
| 7 | `startHls` busca el medio en la pestaña activa en vez de usar el `tabId` del popup | T-018 |
| 8 | Memoria: el archivo entero vive en RAM (pico ≈ 2× el tamaño, hasta 3 a la vez); falta límite o aviso por tamaño | T-023 (+ aviso rápido) |
| 9 | Si `chrome.downloads.resume` falla, la descarga queda huérfana en pausa en Chrome | T-018 |
| 10 | Pausar justo al pasar a ensamblar puede dar un momento 4 activas | T-010b ✔ resuelto |
| 11 | `hlsFailures` crece mientras viva el service worker; `clearTab` no lo limpia | T-019 |
| 12 | Content script: `setInterval` 1 s + `MutationObserver` en todas las páginas y `detectPageTitle` caro cada 1,5 s | T-019 |
| 13 | Datos persistidos leídos con *cast* sin validar forma ni versión | T-015 |
| 14 | Código muerto (`DASH_UNSUPPORTED_ERROR` sin usar, `mode: 'parallel'` nunca asignado, `StartHlsResponse`); `background.ts` (577 líneas) mezcla demasiado | T-015 |
| 15 | Duda: ¿`clearTab` borra los borradores de nombre en navegación SPA (`pushState`)? Comprobar a mano | T-015 |

### Riesgos para la Chrome Web Store
YouTube bloqueado (T-012, hecho) · iconos y capturas generados (T-011, diseño aprobado) · `tabs` y `activeTab` quitados (T-014, hecho) · `<all_urls>` exige revisión en profundidad
y justificar cada permiso · política de privacidad y formulario de datos (T-013) · no imitar "Video DownloadHelper" en nombre ni ficha · mencionar en la ficha que no se elude DRM.

### Huecos de tests más importantes
Orquestación de `background.ts` (transiciones por estado, `reconcile`, `finishEngine`, promoción sin duplicados) · `media-store.ts` (carga en frío, orden
master/hijos, `clearTab` frente a escrituras en vuelo) · protocolo del offscreen (ids desconocidos, `listActive`, revocación) · `directExtension` con
extensiones no multimedia · motores ante conexión colgada y cancelación durante el ensamblado · `registerHls` (reintentos, fallo oculto). → T-015.

## Revisión de T-010 (2 rondas, agente `reviewer`, Opus)

- **Ronda 1: CHANGES_REQUESTED.** Bloqueantes: (1) el estado "Sin progreso" del watchdog lo sobrescribía el `engineFailed{cancelled:true}` posterior del motor; (2) contratos nuevos sin documentar. T-010a/c y el resto de T-010b/d salieron conformes.
- **Ronda 2: APPROVED.** Se corrigió el watchdog (nuevo `src/lib/engine-events.ts`: los eventos tardíos del motor se ignoran), se subió el umbral a 180 s con latidos en los motores, el sondeo de URL fresca distingue fallo pasajero de tamaño distinto, `maskUrl` cubre tokens en la ruta y los errores HLS usan `maskUrl`, `retryDownload` es idempotente y el saneado cubre C1 y U+061C. Documentación alineada con el código.
- Quedó como no bloqueante: ver T-015 (cableado sin tests), T-018 (privacidad residual), T-028 (`engineLive` huérfano) y T-029 (HLS reintentable).
- Pruebas manuales en Chrome real que siguen pendientes: [docs/testing.md](../testing.md#4-checklist-manual-copia-esto-en-tu-pr-y-marca-lo-que-probaste), sección "Errores, reintentos y ciclo de vida".
