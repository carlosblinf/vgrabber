# ADR-0003 — HLS ensamblado en el navegador con `mux.js`; Blob en memoria; sin ffmpeg.wasm

- **Estado:** aceptada (retroactiva)
- **Fecha:** 2026-12-17

## Contexto
El streaming HLS llega como una playlist y cientos de segmentos (`.ts` o fMP4). El usuario espera un único `.mp4`
reproducible. Hay que decidir cómo unir y convertir sin imponer una app externa.

## Decisión
- Parser HLS propio y puro (`hls.ts`): master/media, `EXT-X-MAP`, `BYTERANGE`, `AES-128` (WebCrypto). `SAMPLE-AES`/DRM y live → error claro.
- **fMP4:** concatenar init + segmentos produce un `.mp4` válido.
- **MPEG-TS:** transmux a MP4 con **`mux.js`** (~120 kB). Si falla, se guarda como `.ts` con aviso.
- El resultado se arma en un **Blob en memoria** y se entrega con `chrome.downloads`.
- **No** se incluye `ffmpeg.wasm` (≈30 MB; pesa, complica la revisión de la tienda y la CSP) ni una app nativa.

## Alternativas consideradas
- **ffmpeg.wasm:** más capaz (unir audio y video separados, otros códecs) pero muy pesado y lento. Reevaluado en T-021: no hizo falta (ver ADR-0006).
- **App nativa + Native Messaging (como VDH):** potente, pero obliga a instalar algo y rompe el "solo una extensión".
- **Escritura en streaming a disco (OPFS / File System Access):** evita el límite de memoria; queda como T-023.

## Consecuencias
- Positivas: cero instalación extra, bundle pequeño, sin permisos adicionales.
- Negativas / riesgos: videos muy largos o de varios GB pueden agotar la memoria; el audio HLS separado se une desde T-021 con un muxer propio (ver [ADR-0006](0006-union-de-audio-y-video-hls-con-muxer-propio.md)); sigue sin `ffmpeg.wasm`.
- Revertir: el motor está aislado en `hls.ts`/`hls-download.ts`/`transmux.ts`; cambiar el ensamblado no toca la UI.
