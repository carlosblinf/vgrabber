# T-021 — Unir el audio HLS separado con el video (+ ocultar segmentos `init.mp4`)

- **Estado:** done (pendiente de prueba manual en Chrome)
- **Capa:** lib / offscreen / background / popup
- **Depende de:** ninguna
- **Feature / ADR:** [ADR-0003](../adr/0003-hls-en-el-navegador-con-muxjs.md) (sin `ffmpeg.wasm`: muxer propio, sin dependencias nuevas)

## Contexto
Muchos HLS (p. ej. Dailymotion) publican video y audio en rendiciones separadas (`#EXT-X-MEDIA:TYPE=AUDIO,...,URI=...` y
`AUDIO="grupo"` en la variante). Hoy `downloadHls` baja solo la variante de video y el popup avisa "Audio separado: aún no se une",
con lo que el archivo sale **sin sonido**. Hay que bajar también la pista de audio y unir ambas en **un solo MP4**, sin recodificar.

Además, las listas HLS fMP4 hacen que el detector marque como medio DIRECT los segmentos de inicialización (`init.mp4`, 700–900 B),
que no sirven para nada y ensucian el popup.

## Criterios de aceptación

### A. Selección de la rendición de audio (`hls.ts`)
- [ ] `HlsVariantInfo` gana `audioUrl: string | null`. En `masterToInfo`, para una variante con `audioGroup`, se elige entre las rendiciones `AUDIO` con `url` de ese grupo: `DEFAULT=YES` primero, si no `AUTOSELECT=YES`, si no la primera. `HlsRendition` gana `isDefault`/`autoselect` (parseados de `DEFAULT`/`AUTOSELECT`). `separateAudio` pasa a ser `audioUrl !== null`.
- [ ] Una rendición de audio **sin** `URI` significa audio embebido en el video: `audioUrl = null`, `separateAudio = false`.
- [ ] El audio elegido no se muestra como selector: el idioma/nombre se muestra solo como texto en el popup (p. ej. `Audio: Español`) si se conoce. Sin selector nuevo (fuera de alcance).

### B. Descarga y unión (`hls-download.ts`, nuevo `fmp4-merge.ts`)
- [ ] `downloadHls` acepta `audioUrl?: string | null`. Si viene, descarga la playlist de audio con el **mismo** motor (concurrencia, reintentos, pausa, cancelación, timeouts, descifrado AES-128, latidos). El progreso (`segmentsDone/segmentsTotal/bytes/speed`) suma video + audio como un solo total.
- [ ] Cada pista se normaliza a un **fMP4** (init + fragmentos): si es fMP4 se concatena `init + segmentos`; si es MPEG-TS se transmuxa con `transmuxTsToMp4` por separado (video y audio por separado).
- [ ] Nuevo `src/lib/fmp4-merge.ts` (puro, sin APIs de extensión): `mergeFmp4(video: Uint8Array[], audio: Uint8Array[]): Uint8Array[]` (cada argumento = lista de trozos de un fMP4 ya concatenable: init + fragmentos). Hace:
  1. Parsea cajas ISO-BMFF (`ftyp`, `moov`, `moof`, `mdat`, `trak`, `tkhd`, `mvex/trex`, `traf/tfhd`, `tfdt`…) con comprobación estricta de límites (tamaños `largesize`, caja truncada ⇒ error claro, nunca bucle infinito ni lectura fuera de rango).
  2. Construye un único `moov` con las dos `trak` (la del audio con `track_ID` reasignado si choca con el del video; se reescriben consistentemente `tkhd`, `trex` y el `tfhd` de cada `traf` del audio), actualiza `mvhd.next_track_ID`, y un `ftyp` válido.
  3. Emite los fragmentos `moof+mdat` de ambas pistas **intercalados por tiempo** (`baseMediaDecodeTime / timescale` de cada `tfdt`, estable en empates), sin tocar los datos de los `mdat`. Si algún `trun`/`tfhd` usa `base_data_offset` explícito (no `default-base-is-moof`), se reescribe o se lanza un error claro `unsupported` (no se produce un archivo corrupto en silencio).
  4. Si faltan datos (sin `moov`, sin fragmentos) lanza `Error` con mensaje claro.
- [ ] Si la unión falla por cualquier motivo, `downloadHls` **no pierde la descarga**: devuelve el video sin audio con `warning: 'No se pudo unir el audio (<motivo>); se guardó solo el video.'` (y se muestra como aviso, no como error). Si falla la **descarga** del audio (HTTP, etc.), es un error normal con los mismos reintentos/mensajes enmascarados que el video.
- [ ] El audio/video con DRM (SAMPLE-AES) ya se rechaza en `hls.ts`; mantenlo para la playlist de audio.

### C. Cableado
- [ ] `audioUrl` viaja del popup/`HlsVariantInfo` → mensaje de inicio de descarga → background (`DownloadState` puede guardar `audioUrl`; `separateAudio` se conserva solo si ya no se une, es decir, nunca true tras esta tarea para HLS soportado) → offscreen → `downloadHls`. Revisa `retryDownload` y `engine-events`: el reintento/continuación debe conservar el `audioUrl`.
- [ ] Popup: desaparece el aviso "Audio separado: aún no se une" (en la lista de medios y en Descargas). Si la descarga terminó con `warning` de audio, se muestra ese aviso.
- [ ] Nombre de archivo y extensión: sin cambios (`.mp4`).

### D. Ocultar `init.mp4`
- [ ] No se lista como medio DIRECT un recurso cuyo tamaño conocido sea **< 50 KB** (el tamaño ya se conoce vía `Content-Length` en el detector de `webRequest`; si no se conoce, se sigue mostrando). Constante nombrada y documentada. Los `reportMedia` del content script (elementos `<video>`/`<audio>`) **no** se filtran por tamaño.
- [ ] Test del filtro (con y sin tamaño, justo en el límite).

### Tests
- [ ] `fmp4-merge.test.ts`: construye en el propio test cajas fMP4 sintéticas (helper `box(type, payload)`): video track 1 + audio track 1 (colisión) ⇒ el resultado tiene dos `trak` con IDs distintos, `traf` del audio reescritos, fragmentos intercalados por tiempo, bytes de `mdat` idénticos a los de entrada; caso sin colisión; caja truncada ⇒ error; sin `moov` ⇒ error; `base_data_offset` explícito ⇒ error `unsupported` claro.
- [ ] `hls.test.ts`: elección de rendición (DEFAULT, AUTOSELECT, primera, sin URI ⇒ `null`), `audioUrl` en `masterToInfo`.
- [ ] `hls-download.test.ts`: con `fetchFn` simulado baja video+audio fMP4 y llama al merge; progreso combinado; fallo de unión ⇒ video solo + `warning`; fallo HTTP del audio ⇒ error enmascarado; cancelación durante el audio.
- [ ] `npm run check && npm run build` en verde; el manifest **sin permisos nuevos** ni dependencias nuevas en `package.json`.

## Archivos permitidos
- `src/lib/hls.ts`, `src/lib/hls.test.ts`, `src/lib/hls-download.ts`, `src/lib/hls-download.test.ts` (modificar)
- `src/lib/fmp4-merge.ts`, `src/lib/fmp4-merge.test.ts` (crear)
- `src/lib/types.ts`, `src/lib/downloads.ts` (campos/mensajes mínimos)
- `src/lib/classify.ts`, `src/lib/media-store.ts` y sus tests (solo el filtro de tamaño)
- `entrypoints/background.ts`, `entrypoints/offscreen/main.ts`, `entrypoints/popup/App.tsx` (solo cableado/avisos)

## Fuera de alcance
- Selector de idioma de audio, subtítulos, DASH, `ffmpeg.wasm`, permisos nuevos, tocar `docs/` y `BOARD.md` (los actualiza el arquitecto).

## Notas para quien implemente
- Sin dependencias nuevas. Binario con `DataView`/`Uint8Array`; nada de `Buffer`.
- Los datos pueden ser grandes (cientos de MB): no copies de más (reutiliza los `Uint8Array` de los segmentos, solo reescribe cabeceras de `moof`/`moov` en copias pequeñas).
- Estilo del repo: TypeScript estricto, mensajes de error en español, sin tokens/URLs completas en mensajes (`maskUrl`).

## Revisión
Verificado por el arquitecto: `npm run check` (208 tests) y `npm run build` en verde, manifest sin permisos nuevos, sin dependencias nuevas. Sin revisión independiente (no toca permisos ni seguridad). Falta probar con un HLS real con audio separado.

### Corrección posterior (2026-12-17): HE-AAC en PotPlayer
Con audio HE-AAC de SBR explícito (ASC `2b 92 08 00`: núcleo 22050 Hz, salida 44100 Hz) y `mp4a` declarando 44100, PotPlayer
aplicaba SBR sobre 44100 y decodificaba a 88,2 kHz: todo se reproducía a 13–20× (Chrome no lo sufría). `fmp4-merge.ts` ahora
reescribe el `samplerate` de `mp4a` con la tasa del núcleo cuando el ASC trae SBR/PS explícito (`coreRateFromAsc`); sin SBR no toca nada.
Probado a mano con el archivo real en PotPlayer (1×) y en Chrome (1×, 25 fps). Verificación: 221 tests.
