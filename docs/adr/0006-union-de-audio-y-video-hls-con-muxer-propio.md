# ADR-0006 — Unir el audio y el video HLS con un muxer fMP4 propio (sin ffmpeg.wasm)

- **Estado:** aceptada
- **Fecha:** 2026-12-17

## Contexto
Muchos HLS (p. ej. Dailymotion) publican el video y el audio en rendiciones separadas (`#EXT-X-MEDIA TYPE=AUDIO` con `URI`).
Hasta T-021 solo se bajaba el video y el archivo salía **sin sonido** ([ADR-0003](0003-hls-en-el-navegador-con-muxjs.md) lo dejó como
límite y pidió reevaluar `ffmpeg.wasm` si `mux.js` no bastaba). Hay que producir un único `.mp4` reproducible sin recodificar.

## Decisión
1. **Muxer fMP4 propio** (`src/lib/fmp4-merge.ts`, puro, sin dependencias): une dos fMP4 (init + fragmentos) en un solo `moov` con las dos
   pistas y fragmentos `moof+mdat` **intercalados por tiempo** (`tfdt / timescale`; en empate gana el video). No copia ni toca los `mdat`;
   solo reescribe cabeceras pequeñas (`moov`, `moof`): reasigna el `track_ID` del audio si choca, renumera `mfhd`, descarta `mehd`, `sidx`, `styp`.
   Si el audio llega en MPEG-TS, primero se transmuxa con `mux.js` y entra por la misma vía.
2. **Selección de audio:** de las rendiciones `AUDIO` con `URI` del grupo de la variante: `DEFAULT=YES`, luego `AUTOSELECT=YES`, luego la primera.
   Sin `URI` = audio embebido (no hay nada que unir). **No hay selector de idioma** (fuera de alcance); el popup muestra «Audio: <nombre>».
3. **Si la unión falla, no se pierde la descarga:** se guarda el video solo con el aviso «No se pudo unir el audio (…); se guardó solo el video».
   Si falla la *descarga* del audio, es un error normal (mismos reintentos y mensajes enmascarados que el video).
4. **Límites explícitos** (error `unsupported`, nunca un archivo corrupto en silencio): `tfhd` con `base_data_offset` explícito, `moof` sin su `mdat` contiguo.
5. **Compatibilidad HE-AAC (descubierta probando en PotPlayer):** con SBR explícito (ASC con AOT 5/29: núcleo 22 050 Hz, salida 44 100 Hz) el `mp4a`
   declara 44 100 Hz; PotPlayer lo toma como tasa del núcleo, aplica SBR encima y decodifica a **88,2 kHz**: audio y video (sincronizado al audio)
   se reproducen a 13–20×. Al unir, se reescribe el `samplerate` de `mp4a` con la **tasa del núcleo** del ASC (`coreRateFromAsc`). Sin SBR
   explícito no se toca nada. Comprobado a mano: PotPlayer 1×; Chrome 1×, 25 fps, audio de la duración correcta.
6. **Los segmentos de inicialización no son medios:** el detector de red no lista recursos directos de **menos de 50 KB** con tamaño conocido
   (`MIN_DIRECT_MEDIA_BYTES`; son los `init.mp4` de 700–900 B de los HLS fMP4). Los `<video>`/`<audio>` de la página no se filtran por tamaño.

## Alternativas consideradas
- **ffmpeg.wasm:** une cualquier cosa, pero ≈30 MB, lento, complica la CSP y la revisión de la tienda. Descartado mientras el muxer propio cubra fMP4/TS.
- **mp4box.js / mediabunny (dependencia nueva):** viable, pero añade una dependencia que revisar (ADR por cada una) para un caso acotado.
- **Dos archivos (video y audio) sin unir:** peor experiencia; el usuario espera un solo archivo.
- **Quitar las listas de edición (`edts`) o igualar `mvhd.timescale`:** se probaron como hipótesis para el audio acelerado y **no** lo arreglaban.

## Consecuencias
- Positivas: un solo `.mp4` con sonido, sin permisos ni dependencias nuevas; el fallo de la unión degrada a «solo video» con aviso.
- Negativas / riesgos: ISO-BMFF a mano → un fMP4 raro caerá en el aviso de «solo video»; sin selector de idioma; el audio HE-AAC depende del parche de samplerate.
  Memoria: video y audio se arman en memoria (Blob), como antes ([T-023](../tasks/BOARD.md) sigue pendiente).
- **Lección de pruebas:** Chrome tolera archivos que otros reproductores no. Todo lo que cambie el contenedor o el audio se prueba **también en
  PotPlayer o VLC** (ver [testing.md](../testing.md)).
- Revertir: quitar la llamada a `mergeFmp4` en `hls-download.ts`; vuelve a bajarse solo el video.
