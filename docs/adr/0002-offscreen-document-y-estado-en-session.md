# ADR-0002 — Motores de descarga en un offscreen document; estado en el background + `storage.session`

- **Estado:** aceptada (retroactiva)
- **Fecha:** 2026-12-17

## Contexto
En MV3 el service worker se apaga tras ~30 s sin actividad y no tiene DOM (no puede crear Blobs/URLs de objeto de forma
fiable). Una descarga HLS dura minutos y debe seguir aunque se cierre el popup. Hay que conservar el estado aunque el
worker se reinicie.

## Decisión
- Los **motores** (HLS, directo por rangos, transmux, AES-128) corren en un **offscreen document**
  (`chrome.offscreen`, razón `BLOBS`), que sí tiene DOM, `fetch` y Blob.
- El **background orquesta**: cola, estado y entrega final con `chrome.downloads`. No descarga bytes.
- El **estado** de las descargas, medios por pestaña y borradores de nombre vive en `chrome.storage.session`
  (se borra al cerrar el navegador). El offscreen guarda en memoria solo los segmentos/trozos.
- Al arrancar, el background **reconcilia**: lo que dependía de un offscreen que ya no existe se marca `error`.
- Contrato de mensajes único en `src/lib/types.ts`.

## Alternativas consideradas
- **Descargar en el service worker:** se apaga a mitad de la descarga; sin Blob/URL de objeto fiables.
- **Descargar en el popup:** se pierde al cerrarlo.
- **`storage.local`:** persistiría datos (URLs con tokens) más allá de la sesión; peor para la privacidad y sin utilidad (los tokens expiran).

## Consecuencias
- Positivas: las descargas sobreviven al cierre del popup; la UI es un reflejo del estado.
- Negativas / riesgos: no hay reanudación tras cerrar el navegador (T-025); el offscreen no existe en Firefox
  (un port tendría que usar una página de fondo); hay que cuidar la sincronización background↔offscreen (ver revisión en el board).
- Revertir: mover los motores a otro contexto exige reescribir `entrypoints/offscreen/main.ts` y el reparto en `background.ts`.
