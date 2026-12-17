# T-010b + T-010d — Descargas colgadas, ciclo de vida del offscreen y error HTTP 403 a mitad de una descarga

- **Estado:** done (pruebas manuales en Chrome real pendientes: ver docs/testing.md)
- **Capa:** background / offscreen / lib / popup
- **Depende de:** T-010a-c (debe estar `done`)
- **Feature / ADR:** hallazgos 2 y 10 de la revisión T-007; bug reportado por el usuario (captura); [ADR-0002](../adr/0002-offscreen-document-y-estado-en-session.md), [ADR-0004](../adr/0004-cola-de-3-y-descarga-paralela.md)

## Contexto
**(b)** La revisión encontró descargas que se quedan en "Descargando" sin progreso **ocupando uno de los 3 cupos para siempre**: (1) `resume`
de un motor que ya no existe (el offscreen murió, p. ej. por OOM) se envía sin `ensureOffscreen` y el offscreen responde `ok:true` aunque el job no exista;
(2) ningún `fetch` de segmentos/trozos tiene timeout, así que un servidor que abre la conexión y calla cuelga el motor; (3) `closeOffscreenIfIdle`
(`downloads.ts`) comprueba "nada vivo" y luego hace `await` antes de cerrar: si en medio `launch()` arranca una descarga en el documento existente, este se cierra con el motor dentro;
(4) si se pausa justo cuando el motor ya pasó a ensamblar, queda "Pausada", libera cupo y ensambla igual (momentáneamente 4 activas).

**(d)** El usuario descargó un mp4 directo (382 MB, servicio interno con token de sesión en la URL, `ps=`/`st=`) con rangos paralelos y falló con
**"No se pudo descargar el trozo 73 (HTTP 403)"**, es decir, tras ~72 trozos (≈144 MB) buenos. No se conoce la causa: puede ser caducidad o invalidación del token de la
sesión (el player abre otra sesión y mata las anteriores), un límite del servidor, o rechazo por la concurrencia. Hay que (1) **diagnosticar** con información real,
(2) ser **resistente** a errores transitorios y (3) **no perder lo ya descargado** para poder reintentar.

## Criterios de aceptación

### T-010b — Ciclo de vida y cuelgues
- [ ] El offscreen responde `{ ok: false, error: 'unknown' }` a `pause`, `resume`, `cancel` de ids que no tiene; extrae el manejo de mensajes del offscreen a una función **pura y testeable** (por ejemplo `src/lib/offscreen-protocol.ts`, recibe el mapa de jobs y el mensaje) con tests.
- [ ] El background, antes de enviar `resume`/`pause`/`start` a un motor, hace `ensureOffscreen`; si recibe `unknown` (o el documento no existe) trata la descarga como **motor perdido**: la marca `error` con mensaje claro ("El motor de descarga se reinició; vuelve a descargar"), libera el cupo y promueve la siguiente de la cola.
- [ ] Crear y cerrar el offscreen pasan por la **misma cadena serializada** que ya usa `pumping` (o un mutex equivalente); `closeOffscreenIfIdle` re-comprueba "nada vivo" **dentro** del bloqueo, justo antes de cerrar, y `launch()` marca `engineLive` antes de soltarlo. No puede cerrarse un offscreen con un motor recién lanzado.
- [ ] **Timeout por petición** en HLS (playlist, segmentos, claves) y directo (sondeo, trozos): constante `REQUEST_TIMEOUT_MS` (90 000 ms) en `engine-utils.ts`; el timeout aborta el fetch y cuenta como fallo reintentable (con el backoff ya existente); se combina con la señal de cancelación (`AbortSignal.any` o equivalente) para que cancelar siga funcionando. Tests con temporizadores simulados.
- [ ] **Watchdog**: una descarga `downloading` con `engineLive` sin `engineProgress` durante `STALL_THRESHOLD_MS` (60 000 ms en la ronda 1; **180 000 ms** desde la ronda 2, ver informe) se considera estancada: el background consulta `listActive` al offscreen y, si el job no existe, la marca `error` (mismo mensaje de motor perdido); si existe pero no progresa, la marca `error` "Sin progreso" y cancela el job. Usa `setInterval`/`setTimeout` normales (**no** añadas el permiso `alarms`). Añade `lastProgressAt?: number` a `DownloadState`. La decisión (qué descargas están estancadas) es una función **pura** (`findStalled(downloads, now, thresholdMs)`) con tests.
- [ ] Pausar mientras el motor ya está ensamblando: el motor responde `{ ok: false, error: 'assembling' }` y el background **mantiene** el estado (`assembling`), sin liberar cupo ni mostrar "Pausada". Test del protocolo.
- [ ] Ningún cambio de permisos del manifest.

### T-010d — 403 a mitad de una descarga directa
- [ ] **Diagnóstico**: al fallar un trozo con un error HTTP, `console.warn` (en el offscreen) con: índice del trozo, estado HTTP, segundos desde el inicio de la descarga, bytes descargados hasta el momento, hilos activos en ese instante, y de la respuesta: `retry-after`, `www-authenticate`, `content-type`, `content-length` y los **primeros 200 caracteres del cuerpo si es texto** (puede decir "sesión caducada"). La URL se imprime con la query **enmascarada** (reutiliza el enmascarado de `hls-visibility.ts`). Nunca imprimas cookies ni la URL completa.
- [ ] **Adaptativo**: ante 401/403/429/503 en un trozo, el motor **baja los hilos activos** (3 → 2 → 1) para los trozos siguientes y reintenta ese trozo con backoff más largo (hasta 5 intentos, esperas 1, 2, 4, 8 y 15 s, interrumpibles por cancelación). Ante otros errores sigue el comportamiento actual (3 reintentos). Tests con `fetch` simulado: un 403 transitorio se recupera y baja los hilos; un 403 persistente termina en error tras agotar los intentos.
- [ ] **Mensaje claro**: si se agotan los intentos con 401/403, el error mostrado en el popup dice: "El servidor rechazó el trozo N (HTTP 403). Puede que la sesión o el token de la URL haya caducado: vuelve a reproducir el video en la página y pulsa Reintentar." (N = número de trozo en 1-based).
- [ ] **Conservar lo descargado**: cuando una descarga directa por rangos falla con un error *reintentable* (HTTP 401/403/429/5xx o red), el offscreen **mantiene el job en memoria con los trozos ya bajados** (estado "fallido, reintentable") durante `RETRY_RETENTION_MS` (10 min); pasado ese tiempo, o al cancelar/limpiar, se libera la memoria. `DownloadState` gana `retryable?: boolean`.
- [ ] **Reintentar**: nuevo mensaje `retryDownload{id}` y botón "Reintentar" en el popup para descargas con `status: 'error'` y `retryable: true`. Al pulsarlo la descarga vuelve a `queued` y, al tocarle, el motor **solo pide los trozos que faltan** (los completados no se repiten). Si el job ya se liberó (retención vencida o offscreen reiniciado), el background lo trata como una descarga nueva desde cero con aviso.
- [ ] **URL fresca (mejor esfuerzo)**: al reintentar, el background busca en los medios de **esa pestaña** un directo con el **mismo origen y la misma ruta** (`pathname`) y una URL distinta detectada **después** de la descarga original; si existe, se la pasa al motor (`retryDownload` → `start` con `url` nueva) para que los trozos restantes usen el token nuevo. El motor valida con el sondeo (`Range: bytes=0-0`) que el tamaño total sea **idéntico** al original; si no coincide, falla con un mensaje claro y no mezcla bytes. Documenta la decisión.
- [ ] Aplica **solo a la descarga directa por rangos**. HLS queda fuera (se anota como mejora en el board), salvo el timeout, el watchdog y el protocolo del punto (b), que son comunes.
- [ ] `npm run check && npm run build` en verde, sin permisos nuevos, sin dependencias nuevas.

## Archivos permitidos
- `entrypoints/background.ts`, `entrypoints/offscreen/main.ts`, `entrypoints/popup/App.tsx`, `entrypoints/popup/style.css`
- `src/lib/downloads.ts`, `src/lib/queue.ts` (solo si hace falta), `src/lib/engine-utils.ts`, `src/lib/direct-download.ts`, `src/lib/hls-download.ts`, `src/lib/types.ts`
- `src/lib/offscreen-protocol.ts` (crear), `src/lib/watchdog.ts` (crear, o dentro de `downloads.ts`/`queue.ts` si es más coherente)
- Tests junto a cada archivo (`*.test.ts`, crear o modificar)

## Contratos e interfaces
- `DownloadState`: añade `lastProgressAt?: number` y `retryable?: boolean`.
- Mensajes: añade `retryDownload{ id: string }` (popup → background). Los mensajes `target: 'offscreen'` siguen la forma actual; las respuestas pueden llevar `{ ok: false, error: 'unknown' | 'assembling' }`.
- Documenta en el informe cualquier cambio adicional en `types.ts`.

## Plan de pruebas
- Feliz: 403 transitorio en el trozo 5 → baja a 2 hilos, reintenta y completa; la descarga reintentada tras error baja solo los trozos que faltan.
- Borde: pausar durante `assembling`; cerrar el offscreen mientras hay una descarga pausada y luego reanudarla; dos `launch` casi simultáneos con un cierre pendiente.
- Error: servidor que no responde (timeout); 403 persistente; tamaño distinto al reintentar con URL fresca.

## Fuera de alcance
- Sesiones/tokens de HLS, persistir trozos a disco (T-023), validar `sender` (T-018), rendimiento (T-019).
- No cambiar `MAX_CONCURRENT_DOWNLOADS`, `HLS_SEGMENT_CONCURRENCY` ni `DIRECT_PARALLEL_THREADS` como valores por defecto.

---

## Informe del implementador
```
Estado: hecho en código y tests (sin probar en Chrome real). Pendiente: docs (architecture.md, ADR-0004, features, board) fuera de "Archivos permitidos".
Archivos modificados:
  entrypoints/background.ts, entrypoints/offscreen/main.ts, entrypoints/popup/App.tsx, entrypoints/popup/style.css
  src/lib/downloads.ts, engine-utils.ts, direct-download.ts, hls-download.ts, types.ts
  nuevos: src/lib/offscreen-protocol.ts, src/lib/watchdog.ts
Tests añadidos (152 -> 158 en el último total; archivos nuevos o ampliados):
  offscreen-protocol.test.ts (unknown/assembling/ok, listActive, revoke, parseEngineResponse), watchdog.test.ts (findStalled, splitStalled),
  engine-utils.test.ts (withRequestTimeout con timers simulados), downloads.test.ts (mutex crear/cerrar, re-comprobación dentro del bloqueo, launch concurrente, sendToEngine),
  hls-download.test.ts (timeout de segmento, cancelación en espera), direct-download.test.ts (403 transitorio baja hilos y recupera, 403 persistente -> mensaje exacto + retryable + 6 peticiones,
  404 no reintentable con 3 reintentos, 5xx reintentable, reintento solo pide los trozos que faltan, diagnóstico con URL enmascarada y cuerpo de texto <=200, timeout de trozo, cancelar durante el backoff, pickFreshUrl).
Comandos ejecutados y resultado:
  npx tsc --noEmit -> sin errores
  npx vitest run -> 15 archivos, 158 tests, todos en verde
  npm run build -> OK; manifest sin cambios: permissions = webRequest, downloads, storage, tabs, activeTab, offscreen (sin alarms)
  grep de console.*: solo los logs previos + 2 nuevos en el offscreen (diagnóstico con URL enmascarada; aviso de hilos)
Decisiones tomadas:
  - Timeout: withRequestTimeout (engine-utils) cubre fetch + lectura del cuerpo y se rechaza aunque el fetch ignore la señal; sin AbortSignal.any. Vence = RequestTimeoutError (reintentable), cancelar = AbortError.
    Aplicado a playlist, segmentos, claves (HLS) y sondeo y trozos (directo). No se aplicó al fetch de playlists de detección del background (fuera de los criterios).
  - Mutex: cadena propia en downloads.ts (withOffscreenLock) para ensureOffscreen/closeOffscreenIfIdle (no la de `pumping`). launch() ya marcaba engineLive antes de ensureOffscreen; el cierre re-comprueba tras hasDocument.
  - Protocolo: sendToEngine = ensureOffscreen + send + parseEngineResponse. pause/resume/cancel desconocidos -> unknown -> markEngineLost ("El motor de descarga se reinició; vuelve a descargar.").
    Conjunto `starting` en background: mientras un start no está confirmado, pausar/reanudar no consulta al motor (evita falso "motor perdido"); launch reenvía el estado tras el start como antes.
    pauseDownload ahora consulta al motor ANTES de pasar a "Pausada" (si responde assembling, mantiene el estado).
  - Watchdog: setInterval de 15 s en el background, findStalled/splitStalled puras. lastProgressAt se fija al lanzar/reanudar y en cada engineProgress en ejecución. El motor directo emite progreso antes de cada espera de reintento (señal de vida) para que el backoff de 30 s no parezca un cuelgue.
  - 403 adaptativo: 401/403/429/503 -> hasta 5 REINTENTOS (esperas 1,2,4,8,15 s; 6 peticiones en total por trozo). Bajada de hilos con debounce de 2 s (los hilos que fallan a la vez cuentan como un evento); hilos sobrantes terminan tras su trozo en curso. Otros errores: 3 reintentos como antes.
    El número de trozo en mensajes es ahora 1-based (antes 0-based).
  - Retryable = HTTP 401/403/429/5xx, timeout o error de red; NO lo son 404 y similares, ni Content-Range/rango ignorado (ChunkProtocolError). Solo directas por rangos; HLS siempre non-retryable.
  - Retención: el job queda en `jobs` con phase 'retained' (aparece en listActive, cancelable) y un temporizador de RETRY_RETENTION_MS (10 min, constante en engine-utils); al vencer el offscreen emite `engineReleased` y el background pone engineLive=false conservando retryable (el reintento empieza de cero con aviso).
    En error reintentable el background deja engineLive=true para que el offscreen no se cierre. Limpiar la lista libera los trozos (cancel al offscreen).
  - Reintentar: retryDownload -> status queued con `retryable` como marca de "reintento pendiente"; launch lo consume, pide URL fresca (pickFreshUrl, pura en direct-download.ts) y manda `start` con el mismo id; el offscreen responde `resumed` y reutiliza los trozos.
    Si no estaban (resumed=false y había progreso) se resetean contadores y se avisa "empezó de cero".
  - URL fresca: mismo origen+pathname, kind direct, URL distinta, timestamp posterior al mayor entre createdAt y el de la URL en uso. Si cambia la URL, el offscreen sondea y exige el MISMO total; si no coincide o no se puede sondear, falla (no reintentable, libera los trozos) con mensaje claro. Se eligió liberar y no conservar para evitar un bucle de reintentos contra la misma URL nueva.
  - Cambios adicionales en types.ts: DownloadState.createdAt?, tabId?, lastProgressAt?, retryable?; Message.retryDownload, engineReleased; engineFailed.retryable?. Respuestas del offscreen documentadas en el comentario de OffscreenMessage.
Dudas / riesgos:
  - "Hasta 5 intentos, esperas 1,2,4,8 y 15 s" es ambiguo: se implementó como 1 petición + 5 reintentos (5 esperas). Si se quería 5 peticiones en total, bajar THROTTLE_DELAYS_MS a 4 esperas.
  - El watchdog (60 s) puede saltar antes que el timeout (90 s) si el sondeo inicial o la playlist HLS tardan mucho sin progreso: queda como "Sin progreso" (reintentable manualmente descargando de nuevo).
  - Un trozo de 2 MB a < ~35 KB/s tarda > 60 s sin emitir progreso: posible falso "Sin progreso" en conexiones muy lentas.
  - HLS/fetchBytes sigue incluyendo la URL completa en su mensaje de error (existía antes; puede llevar token y se muestra en el popup). No se tocó; conviene una tarea aparte (usar maskUrl).
  - Docs sin actualizar por restricción de archivos: docs/architecture.md (mensajes nuevos, estados/retryable, constantes REQUEST_TIMEOUT_MS/STALL_THRESHOLD_MS/RETRY_RETENTION_MS, diagrama), ADR-0004 (reintentos y bajada de hilos), docs/features.md, docs/testing.md, BOARD (HLS 403 como mejora).
Criterios NO cumplidos / no verificados:
  - Ninguno omitido en código. No verificado en Chrome real (service worker, offscreen, cierre por OOM, cupos reales).
  - Tests de background.ts y offscreen/main.ts (cableado) no existen: se cubren las partes puras y downloads.ts.
A probar a mano en Chrome (docs/testing.md):
  1. Matar el offscreen (chrome://extensions > service worker/offscreen inspect > cerrar, o reiniciar la extensión) con una descarga pausada y reanudarla: debe salir error "El motor de descarga se reinició" y avanzar la cola.
  2. Servidor que no responde (cortar la red a mitad): tras ~60 s debe pasar a error "Sin progreso" y liberar el cupo.
  3. Directo con token que caduca / 403 a mitad: ver console.warn en el offscreen (inspeccionar offscreen.html), bajada de hilos, mensaje final, botón Reintentar solo bajando los trozos que faltan, y con el video reproducido de nuevo en la página (URL fresca).
  4. Pausar justo al terminar (ensamblando): no debe quedar "Pausada".
  5. Limpiar la lista con un error reintentable y comprobar que no se reintenta; esperar 10 min y reintentar (aviso "empezó de cero").
```

## Informe del implementador — ronda 2
```
Estado: puntos 1-6 resueltos en código y tests (sin probar en Chrome real).
1. Bloqueante "Sin progreso" perdido: nuevo src/lib/engine-events.ts (decideEngineEvent / shouldIgnoreEngineEvent). background.ts: engineProgress, engineFinished y
   engineFailed ignoran eventos de descargas cerradas (error/cancelled/completed) o inexistentes; engineFinished tardío revoca el objectUrl (salvo completed duplicado);
   siempre se llama a closeOffscreenIfIdle. Ya no se sobrescribe `error` con `cancelled`. Tests: watchdog->error + engineFailed{cancelled} no cambia; engineFinished tardío no resucita; eventos normales se aplican.
2. Watchdog vs timeout: STALL_THRESHOLD_MS = 2 x REQUEST_TIMEOUT_MS (180 000), comentario con la relación de las constantes (watchdog.ts). Latidos (onProgress) en motor directo
   (cabeceras recibidas, bajada de hilos, antes de cada espera de reintento/timeout) y HLS (respuesta recibida y reintento programado, incluidas claves/init). Tests con timers simulados:
   descarga con timeouts+reintentos y otra lenta (80 s/trozo) no disparan findStalled; sin señal >180 s sí; el reintento tras timeout emite latido; HLS emite latido al reintentar.
3. Sondeo de URL fresca: probeRangesDetailed (ok | unsupported | transient: red/timeout/401/403/429/5xx) y verifyFreshUrl (direct-download.ts). Pasajero -> DirectDownloadError reintentable
   (conserva trozos; job.url no cambia); no soportado o tamaño distinto -> no reintentable con mensajes propios (liberan trozos). offscreen/main.ts usa verifyFreshUrl; probeRanges mantiene su contrato (null). Tests.
4. Privacidad: hls-download.ts usa maskUrl en el error de segmento/clave. maskUrl enmascara además segmentos de ruta >=24 [A-Za-z0-9_-] (con "=" final), conservando la extensión. Tests (SECRET en query y token en ruta).
   Recorrido de throw new Error( y console.* en motores/utils/offscreen: ningún otro mensaje lleva URL (el diagnóstico directo ya usaba maskUrl).
5. retryDownload idempotente: decideRetry (engine-events.ts) devuelve ok:true si ya está queued con reintento pendiente. Test de decideRetry (el cableado de background.ts sigue sin test).
6. Saneado: INVISIBLE incluye U+0080-009F (el rango 007f-009f) y U+061C. Test.
Archivos: entrypoints/background.ts, entrypoints/offscreen/main.ts, src/lib/{engine-events(.test),watchdog,direct-download(.test),hls-download(.test),hls-visibility(.test),filename(.test)}.ts
Comandos: npx tsc --noEmit sin errores; npx vitest run 16 archivos / 179 tests en verde; npm run build OK; permisos = webRequest, downloads, storage, tabs, activeTab, offscreen (sin cambios).
Decisiones/dudas:
  - Tras un sondeo pasajero fallido el background ya había guardado la URL nueva en sourceUrl; el siguiente Reintentar vuelve a sondear esa URL (el motor sigue con job.url anterior hasta verificarla).
  - HlsError "URL inválida en la playlist: ${ref}" (src/lib/hls.ts, fuera de los archivos permitidos) aún puede incluir una referencia relativa con token: NO resuelto, queda para el board.
  - Las constantes siguen sin prueba en Chrome real; los latidos pasan por el límite de 250 ms del offscreen (no afecta al watchdog de 180 s).
Puntos NO resueltos: ninguno de los 1-6 salvo la nota de hls.ts anterior.
```

## Revisión
```
Veredicto: ronda 1 CHANGES_REQUESTED -> ronda 2 APPROVED
Bloqueantes (ronda 1, resueltos): estado "Sin progreso" sobrescrito por engineFailed{cancelled:true}; documentación de contratos (hecha por el arquitecto)
No bloqueantes (ronda 2): engineLive huérfano si el offscreen muere reteniendo trozos (T-028); hls.ts:100 (corregido) y huecos de maskUrl (T-018); cableado de background.ts sin tests (T-015); lectura-escritura no atómica con caché fría en handlers engine* (T-015)
Verificación: tsc ✔ · vitest 179 tests ✔ · build ✔ · manifest sin permisos nuevos (sin alarms) ✔ · revisor Opus (solo lectura) 2026-12-17
```
