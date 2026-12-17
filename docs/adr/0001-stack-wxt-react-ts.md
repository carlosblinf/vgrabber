# ADR-0001 — Stack: WXT + TypeScript estricto + React (solo popup) + Vitest

- **Estado:** aceptada (retroactiva: documenta lo decidido al crear el proyecto)
- **Fecha:** 2026-12-17

## Contexto
Hace falta una extensión MV3 con varios contextos (service worker, offscreen, content script, popup), tipado
fuerte en los mensajes entre ellos, recarga en desarrollo y un empaquetado que acepte la Chrome Web Store.
El equipo es pequeño y se quiere bajar la barrera para contribuir.

## Decisión
- **WXT** como framework de extensiones (manifest generado desde `wxt.config.ts`, entrypoints por convención,
  HMR, `wxt zip`, posible build para otros navegadores).
- **TypeScript estricto** en todo el código; los mensajes son una unión discriminada en `src/lib/types.ts`.
- **React** únicamente para el popup. El resto no depende de ningún framework de UI.
- **Vitest** para tests unitarios; la lógica de negocio se escribe como funciones puras para poder testearla sin navegador.
- **Node ≥ 22** (lo exige WXT).

## Alternativas consideradas
- **JS/TS vanilla sin framework de extensiones:** menos dependencias, pero manifest a mano, sin HMR y más fricción para contribuir.
- **Plasmo:** más "mágico" y con más acoplamiento al framework.
- **Rust → WASM para el núcleo:** valioso si hubiera criptografía o procesamiento pesado propio; hoy el cuello de botella es la red
  y `mux.js` ya cubre el transmux. Se reconsidera si aparece una necesidad real (p. ej. muxing de audio y video, ver T-021).

## Consecuencias
- Positivas: arranque rápido, contribuir exige solo conocer TS; el popup es fácil de cambiar.
- Negativas / riesgos: dependencia de WXT y de su ritmo de versiones; WXT 0.x puede romper entre versiones menores.
- Revertir: el código en `src/lib` no depende de WXT; solo `entrypoints/` y `wxt.config.ts` están acoplados.
