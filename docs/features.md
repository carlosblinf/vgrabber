# Funcionalidades

Qué hace hoy la extensión (versión 0.1.0) y cuáles son sus límites. Para el *cómo* está construida, ver
[architecture.md](architecture.md); para lo pendiente, el [board](tasks/BOARD.md).

## Estado actual

- **Descarga directa** (mp4, webm, mkv, mov, mp3, m4a): se sondea el servidor con `Range: bytes=0-0`. Si
  responde 206 con `Content-Range` coherente y el archivo pesa al menos 1 MB, se parte en trozos de 2 MB
  y **3 hilos** (`DIRECT_PARALLEL_THREADS`) los bajan en paralelo con reintentos (3, con backoff); el
  resultado se ensambla en orden en un Blob y se guarda con `chrome.downloads`. Si el servidor no
  soporta rangos, no informa el tamaño o es menor de 1 MB, se usa **una sola conexión** con
  `chrome.downloads` (con progreso y velocidad consultados cada segundo).
- **HLS (VOD)**: una entrada por video. Un master playlist se muestra una sola vez con selector de
  calidad (resolución + bitrate + duración estimada); sus variantes se ocultan. Se descarga con
  5 segmentos en paralelo (`HLS_SEGMENT_CONCURRENCY`) y 3 reintentos con backoff, con progreso, velocidad
  y cancelación. El resultado es un `.mp4`: fMP4 se concatena (init + segmentos); MPEG-TS se transmuxa
  con `mux.js` (si falla se guarda como `.ts` con aviso). AES-128 se descifra con WebCrypto. La descarga
  corre en un offscreen document y su estado vive en el background, así que continúa si se cierra el
  popup y se refleja al reabrirlo.
- **Audio HLS separado**: se descarga la rendición de audio elegida y se une al video en un solo `.mp4` (ver Limitaciones y [ADR-0006](adr/0006-union-de-audio-y-video-hls-con-muxer-propio.md)). Si la unión falla se guarda solo el video con aviso.
- **Nombres**: el nombre base se sanea (caracteres inválidos de Windows → `_`, control/bidi/ancho cero fuera, nombres reservados, 120 caracteres) y **se eliminan los emojis** (✔️, 🔥, banderas…; se conservan ©, ® y ™, tildes y ñ). Un nombre que solo tenía emojis usa el por defecto.
- **Segmentos `init.mp4`**: los recursos directos de menos de 50 KB detectados por la red no se listan (son segmentos de inicialización de HLS fMP4).
- **Pausar / reanudar**: en cada descarga activa. En los motores propios (HLS y directo por rangos)
  pausar deja de tomar segmentos/trozos nuevos; los que están en vuelo terminan y todo lo ya descargado
  se conserva en memoria, así que al reanudar continúa sin repetir nada (la velocidad es 0 en pausa). En
  el caso de una sola conexión se usa `chrome.downloads.pause/resume`. Cancelar funciona también
  estando en pausa o en cola. No se puede pausar durante el ensamblado.
- **Cola de 3**: máximo 3 descargas activas a la vez (`MAX_CONCURRENT_DOWNLOADS` en `src/lib/queue.ts`).
  Las demás quedan "En cola" con su posición (FIFO) y arrancan solas al completarse, fallar, cancelarse
  o pausarse una activa. Una descarga pausada no ocupa cupo; al reanudarla vuelve al final de la cola
  si no hay cupo.
- **Limpiar**: el icono de papelera del encabezado "Descargas" quita las completadas, canceladas y con
  error (no toca activas, en cola ni pausadas); cada una terminada tiene además una "x" individual.
- **Título del episodio (player)**: en sitios SPA el `document.title` suele ser genérico (p. ej. "ExamplePlay")
  mientras el player muestra el título real ("T1 · E6 · Título de ejemplo de un episodio"). El content
  script lo detecta con esta prioridad y lo manda al background (por pestaña, en memoria y
  `chrome.storage.session`, se limpia con la pestaña):
  1. **Selector por host** de `src/lib/title-selectors.ts` (si está configurado y el elemento existe).
  2. **Heurística del player**: para cada `<video>` visible se toma su contenedor (el ancestro más
     cercano que contiene textos) y se miran los elementos de texto visibles (no botones, inputs, menús,
     `aria-hidden` ni roles de control) de 3 a 150 caracteres cuyo centro cae en el **cuarto superior** del
     área video+contenedor. Se descartan controles ("Calidad", "Velocidad", "Audio y subtítulos",
     "Siguiente episodio", tiempos "10:47", "1.5x"...; lista ES/EN en `player-title.ts`) y títulos
     genéricos. Gana el de **mayor tamaño de fuente** (+2 si es negrita), con desempate por cercanía al borde
     superior.
  3. `og:title` / `twitter:title`, y si no el primer `<h1>` visible.
  4. `document.title`.
  Son genéricos el nombre del sitio (`og:site_name`, `application-name`), el host y los textos de menos
  de 3 caracteres: se saltan hasta llegar a `document.title`. El título se relee con un throttle (1,5 s)
  al mutar el DOM, al cambiar la URL de la SPA (Navigation API, `popstate`, `hashchange` y comprobación
  de `location.href`; no se parchea `history.pushState` porque un content script vive en un mundo aislado y
  no vería las llamadas de la página) y al abrir el popup. Se usa en el nombre por defecto (HLS siempre;
  directos solo cuando viene del selector o del player, si no se mantiene el nombre de la URL), en la
  cabecera de las tarjetas HLS y se actualiza en las entradas **no editadas** al cambiar de episodio; los
  nombres editados (borradores) no se pisan. Un título con tildes y el punto medio `·` es un nombre
  válido en Windows y se conserva tal cual; solo se sustituyen los caracteres inválidos (`: / ? ...`).
  - **Diagnóstico**: en la consola de la pestaña (nivel Verbose/Debug) aparece
    `[video-grabber] título: ... | fuente: ... | candidatos: [...]` con el título elegido, su fuente
    (`selector|heuristic|og|h1|document.title`) y los 3 mejores candidatos con su puntuación.
  - **Añadir un selector por host**: si la heurística falla en un sitio, inspecciona el elemento con el
    título y añade en `src/lib/title-selectors.ts`, p. ej. `'192.0.2.10:8943': '.player-header .title'`
    (la clave es el host con puerto, o solo el hostname). Reconstruye con `npm run build` y recarga.
- **Renombrar antes de descargar**: cada entrada descargable (HLS y directos) tiene un campo con el nombre
  del archivo (plegado por defecto: se despliega con el **icono de lápiz** junto al botón Descargar,
  y se pliega al volver a pulsarlo; si ya hay un nombre editado el icono se resalta y el campo aparece
  desplegado al reabrir el popup), prellenado con el nombre por defecto (título de la página + calidad en HLS; nombre de la
  URL o título en directos) y la **extensión fija** al lado (`.mp4`, o la real del directo). Solo se
  cambia el nombre. Se sanea en `filename.ts` (caracteres inválidos de Windows, máx. 120 caracteres,
  espacios/puntos finales, nombres reservados como CON/NUL, que reciben un prefijo `_`); si queda vacío se
  usa el nombre por defecto. La extensión nunca la controla el usuario: lo que escriba tras un punto
  (p. ej. `.exe`) forma parte del nombre (`x.exe.mp4`), salvo que sea justo la extensión final (`.mp4`,
  y en HLS también `.ts`), que se descarta para no duplicarla. En HLS la extensión la decide el motor
  (`.mp4`, o `.ts` si falla el transmux). En HLS con selector de calidad, el nombre por defecto sigue a
  la calidad mientras no se edite; si el usuario lo editó, no se pisa. El borrador sobrevive a cerrar el
  popup (`chrome.storage.session`, por pestaña y medio) y se borra al descargar o cuando la entrada
  desaparece. Enter en el campo no inicia la descarga. El nombre elegido se ve en "Descargas".
- **HLS fallidos ocultos**: si una playlist `.m3u8` no se puede leer (error de red, HTTP no-2xx o
  contenido que no es una playlist) no aparece en el popup ni cuenta en el badge; en la consola del
  service worker queda un `console.warn` con el motivo y la URL con la query enmascarada. Típico: playlists de
  sesiones viejas cuyos tokens (`ps=`, `st=`) expiraron al abrir el player otra sesión. No se recuerdan
  como fallidas: si la URL se detecta de nuevo se reintenta (máx. 3 intentos, 3 s entre ellos, el
  contador se reinicia tras 60 s). Siguen visibles, con su motivo y sin botón, los errores de contenido no
  soportado: live (sin ENDLIST) y protegido/DRM.
- Si el service worker se reinicia, al arrancar se reconcilia el estado: una descarga cuyo motor ya no
  existe se marca como error con un mensaje claro en lugar de quedarse colgada.
- Videos `blob:` (MSE): se muestra un aviso; se detectan solo si hay peticiones de red de medios.

- **Errores a mitad de una descarga y Reintentar (directos por rangos)**: si el servidor rechaza un trozo (401/403/429/503), la extensión baja los hilos
  (3→2→1) y reintenta con esperas crecientes. Si no se recupera, la descarga queda en **error** con un mensaje que explica que la sesión o el token de la
  URL puede haber caducado. Los trozos ya bajados se **conservan 10 minutos** y el botón **Reintentar** pide solo los que faltan; si entretanto volviste a
  reproducir el video y apareció una URL nueva del mismo archivo (mismo origen y ruta), se usa esa, siempre que el tamaño total coincida.
  En HLS un error aún obliga a empezar de nuevo.
- **Sin progreso / motor perdido**: si una descarga no da señales de vida durante 3 minutos se marca como error "Sin progreso"; si el motor de descarga se
  reinicia (por ejemplo por falta de memoria), las descargas afectadas pasan a error en vez de quedarse colgadas ocupando uno de los 3 cupos.
- **Extensión del archivo guardado**: solo puede ser una de una lista de formatos de medio (mp4, m4v, webm, mkv, mov, mp3, m4a, aac, ogg, oga, ogv, opus,
  wav, flac); si la URL no trae una, se usa la del `Content-Type` y, en último caso, `.mp4`. Una página no puede hacer que se guarde `.exe` o `.hta`.

## Limitaciones

- **Audio separado**: si el master usa `#EXT-X-MEDIA TYPE=AUDIO` con URI, se descarga también esa pista (DEFAULT, luego AUTOSELECT, luego la primera)
  y se une al video en un solo MP4 sin recodificar (`fmp4-merge.ts`). Limitaciones: sin selector de idioma; si la unión falla se guarda solo el video con aviso.
- **Sitios restringidos**: no se detectan ni se descargan medios en YouTube (`youtube.com`, `youtube-nocookie.com`, `youtu.be`, `googlevideo.com`, `ytimg.com`) porque sus términos lo prohíben ([ADR-0005](adr/0005-permisos-y-politica-de-contenido.md)). La lista vive en `src/lib/restricted-sites.ts`; el popup muestra un aviso en esos sitios.
- **Live** (sin `#EXT-X-ENDLIST`): no soportado.
- **DRM** (SAMPLE-AES, Widevine, FairPlay, etc.): no soportado, se muestra "contenido protegido".
- **DASH** (`.mpd`): se detecta pero no se descarga ("No soportado aún").
- **Memoria**: todo el video se arma en memoria como Blob antes de guardarse. Los videos muy largos
  o de muy alta calidad (varios GB) pueden agotar la memoria del navegador; la descarga fallaría.
- Los medios `m3u8` se leen con `fetch` con cookies; sitios que exigen `Referer`/headers especiales
  pueden fallar.
