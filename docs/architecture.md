# Arquitectura

Cómo está construida la extensión. Qué hace: [features.md](features.md). Por qué se decidió así: [adr/](adr/).

## 1. Los cuatro contextos

Una extensión MV3 son varios programas separados que solo se comunican por mensajes. Aquí:

```mermaid
flowchart LR
  P[Popup<br/>React] -- getMedia · start* · pause/resume/cancel · retryDownload · clearFinished · getDownloads --> B
  C[Content script<br/>en cada pestaña] -- reportMedia · pageTitle --> B
  B[Background<br/>service worker] -- detectPageTitle --> C
  B -- "start · pause · resume · cancel · revoke · listActive" --> O
  O[Offscreen document<br/>motores de descarga] -- "engineProgress · engineFinished · engineFailed · engineReleased · directFallback" --> B
  B -- "pageTitleUpdate · downloadUpdate · downloadsRemoved" --> P
  B -. chrome.webRequest .-> N[(Red)]
  O -. fetch con cookies .-> N
  B -- chrome.downloads --> D[(Disco)]
  B <--> S[(chrome.storage.session)]
```

| Contexto | Archivo | Qué hace | Qué NO hace |
|---|---|---|---|
| **Background** (service worker) | `entrypoints/background.ts` | Detecta medios con `webRequest`, clasifica y agrupa HLS, guarda estado por pestaña, mantiene la cola (máx. 3), crea el offscreen, entrega el archivo con `chrome.downloads`, reconcilia al arrancar | No descarga bytes. Puede apagarse en cualquier momento (MV3): todo lo importante se persiste |
| **Offscreen document** | `entrypoints/offscreen/main.ts` | Motores: HLS (`hls-download.ts`), directo por rangos (`direct-download.ts`), transmux TS→MP4, AES-128. Pausa/cancela. Ensambla un Blob y crea la URL de objeto | No conoce la UI ni la cola |
| **Content script** | `entrypoints/content.ts` | Lee `<video>/<audio>/<source>`, avisa de `blob:`, detecta el título del episodio (`player-title*.ts`) | No hace red ni descargas |
| **Popup** | `entrypoints/popup/` | Muestra medios y descargas, calidad, nombre editable. Todo lo pide al background | Sin lógica de negocio ni estado propio duradero |

Los tipos de **todos** los mensajes están en [`src/lib/types.ts`](../src/lib/types.ts) (uniones discriminadas por `type`).
Los mensajes background→offscreen llevan `target: 'offscreen'`.

## 2. Flujos principales

### Detección
1. `webRequest.onResponseStarted` (solo observa) ve una respuesta → `classify.ts` decide `direct | hls | dash` o la ignora
   (segmentos `.ts`/`.m4s`, tipos no multimedia). El content script añade lo que ve en el DOM.
2. `media-store.ts` guarda por pestaña (memoria + `storage.session` clave `tab:<id>`), deduplica por URL y actualiza el badge.
3. Si es `.m3u8`, el background la descarga con `fetch` y la parsea (`hls.ts`): un **master** se muestra una vez con sus
   calidades; las variantes se ocultan. Las playlists que fallan se **ocultan** (`hls-visibility.ts`), salvo live/DRM.
4. Al navegar o cerrar la pestaña se limpia su estado.

### Descarga
1. El popup envía `startHlsDownload` / `startDirectDownload` (con `baseName`, el nombre elegido sin extensión).
2. El background crea un `DownloadState` (`downloads.ts`, clave `downloads` en `storage.session`) en estado `queued`.
   `queue.ts` (pura) decide cuáles están activas: **máx. 3**; FIFO; una pausada no ocupa cupo.
3. Al tocarle, el background asegura el offscreen y manda `start`. El motor emite `engineProgress` periódicos.
4. Directos: sondeo `Range: bytes=0-0`; si hay 206 coherente y ≥ 1 MB → trozos de 2 MB con 3 hilos; si no →
   `directFallback` y se baja con `chrome.downloads` (una conexión).
5. Fin: el motor crea el Blob y su URL → `engineFinished` → el background llama a `chrome.downloads.download` con el
   nombre `composeFilename(baseName, ext)` y luego manda `revoke`.

### Estados de una descarga

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> downloading: hay cupo (<3 activas)
  downloading --> paused: pauseDownload
  paused --> queued: resumeDownload (vuelve a la cola)
  downloading --> assembling: todos los trozos listos
  assembling --> completed
  downloading --> error
  queued --> cancelled
  downloading --> cancelled
  paused --> cancelled
  completed --> [*]: clearFinished
  error --> queued: retryDownload (solo directos por rangos con trozos conservados)
  queued --> error: motor perdido / reconcile tras reinicio
  paused --> error: motor perdido / reconcile tras reinicio
  assembling --> error
  assembling --> cancelled
  error --> [*]: clearFinished
  cancelled --> [*]: clearFinished
```

`DownloadStatus = 'queued' | 'downloading' | 'paused' | 'assembling' | 'completed' | 'error' | 'cancelled'`.
No se puede pausar en `assembling`.

### Resiliencia y ciclo de vida del motor

Qué ocurre cuando algo sale mal (introducido por T-010b/d tras la revisión T-007):

- **Protocolo del offscreen** (`src/lib/offscreen-protocol.ts`, puro): `pause`/`resume`/`cancel` de un id que el offscreen no tiene responden
  `{ ok: false, error: 'unknown' }`; pausar un job que ya está ensamblando responde `{ ok: false, error: 'assembling' }` y el background **mantiene**
  el estado `assembling` (no libera cupo).
- **Motor perdido:** antes de mandar `start`/`pause`/`resume` el background hace `ensureOffscreen`. Si recibe `unknown` (el offscreen murió, p. ej. por memoria),
  marca la descarga `error` ("El motor de descarga se reinició…"), libera el cupo y promueve la siguiente de la cola.
- **Un solo candado para el offscreen:** crear y cerrar el documento pasan por un candado propio (`offscreenChain` en `downloads.ts`), serializado; `closeOffscreenIfIdle`
  vuelve a comprobar "nada vivo" **dentro** del candado, y `launch()` marca `engineLive` antes de soltarlo. Un offscreen no puede cerrarse con un motor recién lanzado.
- **Timeout por petición** (`REQUEST_TIMEOUT_MS`, `engine-utils.ts`): playlist, segmentos, claves, sondeo y trozos abortan si no terminan; cuenta como fallo reintentable. (Excepción: si el **primer** sondeo de un directo falla de forma pasajera, se cae a una sola conexión con `chrome.downloads`, no a un error reintentable.)
- **Watchdog** (`src/lib/watchdog.ts`, `findStalled` puro): una descarga `downloading` con `engineLive` sin señal de vida durante `STALL_THRESHOLD_MS` se marca `error`
  ("Sin progreso") y se cancela el job. Los motores emiten **latidos** (petición completada, reintento, timeout, bajada de hilos) que refrescan `lastProgressAt`.
  Relación entre constantes: `REQUEST_TIMEOUT_MS` < `STALL_THRESHOLD_MS`, para que el timeout y los reintentos actúen antes que el watchdog. No usa `chrome.alarms` (sin permiso nuevo).
- **Eventos tardíos del motor se ignoran:** si el background ya cerró una descarga (`error`, `cancelled`, `completed`) o ya no existe, los `engineProgress`/`engineFinished`/`engineFailed`
  posteriores no cambian su estado (p. ej. el `cancelled` que el motor emite tras un "Sin progreso" no debe sobrescribir el `error`).
- **Errores HTTP a mitad de una descarga directa por rangos** (401/403/429/503): diagnóstico en la consola del offscreen (trozo, estado, tiempo, bytes, hilos, `retry-after`, `www-authenticate`,
  tipo de contenido y hasta 200 caracteres del cuerpo si es texto; URL con la query y los segmentos de ruta tipo token **enmascarados**, nunca cookies); se **bajan los hilos 3→2→1**
  y se reintenta el trozo con esperas de 1, 2, 4, 8 y 15 s. Si se agotan los intentos, el mensaje explica que la sesión o el token pudo caducar.
- **Reintentar sin perder lo bajado:** ante un error reintentable el offscreen **conserva los trozos** `RETRY_RETENTION_MS` (10 min); `retryDownload` devuelve la descarga a la cola y el motor
  pide **solo los trozos que faltan**. Si el job ya se liberó (retención vencida, offscreen reiniciado) se empieza de cero con aviso. Al reintentar, el background busca en la misma pestaña
  un directo con el **mismo origen y la misma ruta** detectado después (URL con token nuevo); el motor valida con el sondeo que el **tamaño total sea idéntico** y cada trozo comprueba
  `Content-Range` antes de aceptarse, para no mezclar bytes de dos archivos. Aplica solo a directos por rangos; HLS aún no es reintentable (ver board).

## 3. Estado y persistencia

| Dónde | Qué | Clave |
|---|---|---|
| Memoria del background | cachés de lo de abajo | — (se pierde al apagarse el worker) |
| `chrome.storage.session` | medios por pestaña | `tab:<tabId>` |
| `chrome.storage.session` | descargas (todas) | `downloads` |
| `chrome.storage.session` | borradores del nombre | `nameDrafts:<tabId>` |
| `chrome.storage.session` | título del player por pestaña | ver `media-store.ts` |
| Memoria del offscreen | segmentos/trozos ya bajados, AbortControllers, URLs de objeto | — |

Campos de `DownloadState` añadidos por T-010: `createdAt`, `tabId` (pestaña de origen, para buscar la URL fresca al reintentar), `lastProgressAt` (latido para el watchdog) y `retryable` (el botón Reintentar solo sale si es `true`).

`storage.session` se borra al cerrar el navegador. **No se usa `storage.local` ni `sync`**: no se guarda nada
permanente ni se sincroniza con ninguna cuenta.

**Reinicio del service worker:** al arrancar, el background reconcilia: una descarga con `engineLive` cuyo
offscreen ya no la tiene se marca `error` con un mensaje claro en vez de quedarse colgada.

## 4. Constantes que importan

| Constante | Valor | Archivo |
|---|---|---|
| `MAX_CONCURRENT_DOWNLOADS` | 3 | `src/lib/queue.ts` |
| `HLS_SEGMENT_CONCURRENCY` | 5 segmentos a la vez por descarga | `src/lib/hls-download.ts` |
| `DEFAULT_RETRIES` | 3 (backoff exponencial) | `src/lib/hls-download.ts` |
| `DIRECT_PARALLEL_THREADS` | 3 | `src/lib/direct-download.ts` |
| `DIRECT_CHUNK_SIZE` | 2 MB | `src/lib/direct-download.ts` |
| `DIRECT_MIN_PARALLEL_SIZE` | 1 MB | `src/lib/direct-download.ts` |
| `HLS_MAX_ATTEMPTS` / `HLS_RETRY_DELAY_MS` / `HLS_RETRY_RESET_MS` | 3 / 3 s / 60 s | `src/lib/hls-visibility.ts` |
| `MAX_NAME_LENGTH` | 120 | `src/lib/filename.ts` |
| `REQUEST_TIMEOUT_MS` | 90 s por petición | `src/lib/engine-utils.ts` |
| `STALL_THRESHOLD_MS` | 180 s sin señal de vida → "Sin progreso" | `src/lib/watchdog.ts` |
| `RETRY_RETENTION_MS` | 10 min conservando trozos tras un error reintentable | offscreen / `direct-download.ts` |
| Backoff ante 401/403/429/503 | 1, 2, 4, 8 y 15 s (hasta 5 reintentos); hilos 3→2→1 | `src/lib/direct-download.ts` |

Conexiones simultáneas máximas: 3 descargas × 5 = **15** en HLS, 3 × 3 = **9** en directos.

## 5. Permisos del manifest y por qué

| Permiso | Motivo |
|---|---|
| `webRequest` | Observar (no bloquear) las respuestas de red para detectar medios |
| `downloads` | Guardar el archivo final y las descargas de una sola conexión |
| `storage` | `storage.session` para el estado (el service worker se apaga) |
| `offscreen` | Documento oculto donde corren los motores (el service worker no puede mantener descargas largas ni crear Blobs de gran tamaño) |
| `host_permissions: <all_urls>` | Hay que poder observar y pedir medios en cualquier sitio. Es el permiso que más revisión provoca: ver [chrome-web-store.md](chrome-web-store.md) |

`tabs` y `activeTab` se quitaron (T-014): con `<all_urls>` ya se leen `tab.url` y `tab.title`, y `chrome.tabs.get/query/sendMessage/onUpdated/onRemoved` no los necesitan.

Cualquier permiso nuevo requiere ADR. Ver [ADR 0005](adr/0005-permisos-y-politica-de-contenido.md).

## 6. Mapa de `src/lib`

| Módulo | Responsabilidad | ¿Puro? |
|---|---|---|
| `types.ts` | Tipos compartidos y unión de mensajes | sí |
| `classify.ts` | url + content-type → `direct`/`hls`/`dash`/ignorar | sí |
| `hls.ts` | Parser HLS (master, media, fMP4, BYTERANGE, AES-128; errores live/DRM) | sí |
| `hls-download.ts` | Motor HLS: concurrencia, reintentos, pausa, descifrado, ensamblado | sí (fetch inyectable) |
| `direct-download.ts` | Sondeo de rangos y descarga por trozos con N hilos | sí (fetch inyectable) |
| `engine-utils.ts` | `PauseGate`, `SpeedMeter`, errores de cancelación (compartido) | sí |
| `transmux.ts` | TS → MP4 con `mux.js` | casi |
| `fmp4-merge.ts` | Une video y audio fMP4 en un solo MP4 sin recodificar (ADR-0006); parche de samplerate HE-AAC | sí |
| `restricted-sites.ts` | Lista de sitios cuyos términos prohíben la descarga y `shouldIgnoreMedia` (ADR-0005) | sí |
| `queue.ts` | Cola FIFO con máximo de activas | sí |
| `offscreen-protocol.ts` | Manejo puro de los mensajes del offscreen (`unknown`, `assembling`) | sí |
| `watchdog.ts` | `findStalled`: qué descargas llevan demasiado sin señal de vida | sí |
| `hls-visibility.ts` | Qué se muestra, badge, enmascarado de URL, reintento acotado | sí |
| `filename.ts` | Nombres seguros, `composeFilename`, nombres reservados de Windows | sí |
| `format.ts` | Tamaño, duración, velocidad legibles | sí |
| `player-title.ts` / `player-title-dom.ts` | Puntuación de candidatos (puro) / lectura del DOM (fino) | sí / no |
| `title-selectors.ts` | Mapa host → selector CSS del título | datos |
| `media-store.ts` · `downloads.ts` · `name-drafts.ts` | Persistencia en `storage.session` | no (chrome) |

## 7. Qué no cubre la arquitectura actual (ver el board)

DASH, live, DRM, escritura en streaming a disco (hoy todo va a un Blob en memoria),
cabeceras `Referer`/`Origin`, reanudar tras reiniciar el navegador, pruebas e2e. Cada uno tiene su tarea en
[BOARD.md](tasks/BOARD.md).
