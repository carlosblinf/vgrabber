# CLAUDE.md — Video Grabber

Contexto permanente para agentes (Claude Code y similares). Léelo completo antes de tocar código.

## Qué es

Extensión de Chrome (Manifest V3) que detecta videos y audios de la pestaña actual y permite descargarlos,
al estilo de Video DownloadHelper: archivos directos (mp4, webm, mp3…) y streaming HLS (`.m3u8`) que se
ensambla y entrega como `.mp4`.

- **Usuarios y flujo principal:** la persona abre un sitio con video, lo reproduce, pulsa el icono de la
  extensión, ve la lista de medios detectados, opcionalmente elige calidad y renombra, y descarga con
  progreso, pausa y cola.
- **Integraciones:** ninguna. Sin backend propio, sin telemetría, sin cuentas. Solo habla con los sitios de
  los que se descarga.
- **Datos sensibles:** las URLs de medios suelen llevar tokens de sesión (`ps=`, `st=`…) y se piden con las
  cookies del usuario. Nunca se registran completas ni salen del navegador.
- **Distribución:** código abierto (MIT); objetivo: Chrome Web Store. **Idioma de la interfaz:** español.

## Estado y dónde retomar (léelo primero)

- **Versión 0.1.0, alfa funcional.** Probada a mano en Chrome/Brave con HLS (TS y fMP4) y descargas directas.
  Pausa, cola de 3, rangos paralelos y renombrado solo tienen tests con `fetch` simulado además de las pruebas manuales.
- **Revisión independiente (T-007) → T-010:** los 3 bloqueantes y el 403 a mitad de descarga están resueltos (revisor Opus, APPROVED en la ronda 2). Falta probar a mano en Chrome real lo nuevo (ver `docs/testing.md`) y las tareas previas a la tienda. **Qué está hecho y qué falta:** [`docs/tasks/BOARD.md`](docs/tasks/BOARD.md) (fuente de verdad).
- **Qué hace:** [`docs/features.md`](docs/features.md). **Cómo está hecha:** [`docs/architecture.md`](docs/architecture.md) y [`docs/adr/`](docs/adr/).
- **Para retomar en una sesión nueva:** 1) lee este archivo, 2) lee el board, 3) `npm install && npm run check`,
  4) elige la primera tarea `todo` sin dependencias pendientes, 5) sigue el arnés (sección más abajo).

## Comandos

| Acción | Comando |
|---|---|
| Instalar | `npm install` (requiere Node ≥ 22) |
| Desarrollo (recarga automática) | `npm run dev` |
| Tests | `npm test` |
| Tipos | `npm run typecheck` |
| Tipos + tests | `npm run check` |
| Build de producción → `.output/chrome-mv3` | `npm run build` |
| Zip para la tienda → `.output/*.zip` | `npm run zip` |
| **Verificación completa (obligatoria antes de dar algo por hecho)** | `npm run check && npm run build` |

Cargar a mano: `chrome://extensions` → Modo desarrollador → *Cargar descomprimida* → `.output/chrome-mv3`.
Recarga el botón ⟳ de la extensión tras cada build.

## Arquitectura (resumen; detalle en `docs/architecture.md`)

WXT + TypeScript estricto + React (solo el popup) + Vitest. Cuatro contextos que se hablan con mensajes
tipados definidos **solo** en `src/lib/types.ts`:

```
entrypoints/background.ts    service worker: detecta medios (webRequest), estado por pestaña, cola de
                             descargas (máx. 3), crea el offscreen, reparte mensajes. ORQUESTA, no descarga.
entrypoints/offscreen/       offscreen document: motores de descarga (HLS y directo por rangos), pausa,
                             cancelación, ensamblado en Blob. Es donde vive el trabajo pesado.
entrypoints/content.ts       content script (<all_urls>): <video>/<audio>/<source> y título del episodio.
entrypoints/popup/           UI React: lista de medios, calidad, nombre, descargas. Sin lógica de negocio.
src/lib/                     lógica compartida. Preferir funciones PURAS (sin chrome.* ni DOM) para poder
                             testearlas: classify, hls, queue, filename, player-title, hls-visibility…
```

Los módulos de `src/lib` que sí tocan `chrome.storage` o el DOM son pocos y deben seguir así:
`downloads.ts`, `media-store.ts`, `name-drafts.ts` (storage) y `player-title-dom.ts` (DOM). Si una regla de
negocio se puede escribir como función pura, va en un módulo puro y con test.

**Reglas de dependencias**
- El popup no descarga ni decide la cola: pide al background con mensajes.
- El background no descarga bytes: delega en el offscreen.
- El offscreen no conoce la UI: solo recibe órdenes y emite `engine*`.
- El estado de las descargas vive en el background + `chrome.storage.session`; el offscreen guarda solo lo que
  está en memoria (segmentos/trozos).

## Prohibido

- Telemetría, analítica, llamadas a servidores de terceros, `eval`/código remoto. (Requisito de la Chrome Web Store y de la promesa de privacidad.)
- Añadir **permisos del manifest** o **dependencias** sin un ADR en `docs/adr/`.
- Saltar o descifrar **DRM** (Widevine, FairPlay, SAMPLE-AES…). Se detecta y se informa, nada más.
- Registrar URLs completas con tokens o cabeceras/cookies. Usa el enmascarado de `hls-visibility.ts`.
- Aceptar URLs que no sean `http:`/`https:` en cualquier fetch o descarga.
- Cambiar un tipo de mensaje o un estado sin actualizar `types.ts`, `docs/architecture.md` y los tests.
- Código específico para un sitio concreto dentro de la lógica. Lo único permitido es el mapa
  `src/lib/title-selectors.ts` (host → selector CSS del título).
- Datos privados en el repo: URLs/IPs internas, nombres o correos de personas, tokens. Los fixtures usan
  `example.com`, `192.0.2.x` (rango de documentación) y textos genéricos.
- Dejar el repo sin tests en lógica nueva (ver Convenciones).

## Comprobaciones automáticas

- `npm run check` → tipos estrictos + todos los tests.
- `npm run build` → debe terminar sin errores; revisa que `.output/chrome-mv3/manifest.json` **no tenga permisos nuevos**.
- `grep -rn "10\.\|192\.168\.\|://localhost" src entrypoints --include=*.ts --include=*.tsx | grep -v test` → no debe haber hosts privados.
- `grep -rnE "console\.(log|warn|debug|error)" src entrypoints` → solo los logs de diagnóstico ya existentes (con URL enmascarada).

## Puntos de extensión

- **Nuevo tipo de medio o formato:** reconocerlo en `src/lib/classify.ts`; si necesita motor, nuevo archivo en
  `src/lib/` (puro) + integración en `entrypoints/offscreen/main.ts` + mensajes en `types.ts`.
- **Nuevo mensaje:** unión discriminada en `src/lib/types.ts`; handler en `background.ts`; test del tipo si es lógica.
- **Título de episodio en un sitio que falla:** añadir `host: 'selector'` en `src/lib/title-selectors.ts`.
- **Nuevo motor (p. ej. DASH):** módulo puro como `hls.ts` (parser) + `hls-download.ts` (descarga), mismo contrato `engine*`.
- **Cambio de límites (cola, hilos):** constantes `MAX_CONCURRENT_DOWNLOADS`, `HLS_SEGMENT_CONCURRENCY`,
  `DIRECT_PARALLEL_THREADS`; documentar el motivo en el ADR 0004.

## Convenciones

- TypeScript estricto; sin `any` (usa `unknown` y valida en los bordes: mensajes, respuestas de red, storage).
- Lógica nueva = función pura + test en `*.test.ts` junto al archivo. `fetch` simulado, nunca red real en tests.
- Textos de interfaz en español; identificadores y comentarios de código en inglés o español, pero consistentes con el archivo.
- Archivos pequeños y con una responsabilidad. Comentarios solo para el *porqué*.
- Mensajes de commit: [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
- Todo lo que dependa del navegador real (offscreen, service worker, transmux de TS reales) **se prueba a mano**
  con [`docs/testing.md`](docs/testing.md); si no puedes probarlo, dilo explícitamente.

## Arnés de agentes (variante liviana)

Detalle en [`docs/harness.md`](docs/harness.md). Los roles viven en `.claude/agents/`.

| Rol | Archivo | Responsabilidad |
|---|---|---|
| Arquitecto-orquestador | `.claude/agents/architect.md` (sesión principal, `/orchestrate`) | Diseña, escribe ADRs, redacta el brief, delega, **repite la verificación**, cierra |
| Implementador | `.claude/agents/implementer.md` (`model: sonnet`) | Implementa UNA iteración con tests; no puede probar en Chrome real |
| Revisor | `.claude/agents/reviewer.md` (`model: opus`) | A demanda y antes de publicar; solo lectura; emite APPROVED / CHANGES_REQUESTED |

- Variante liviana: brief en un mensaje (alcance + restricciones + verificación obligatoria) en vez de un archivo
  de tarea; cada iteración deja una fila en la tabla "Hecho" del board. Cambios en contratos, permisos, cola o
  cualquier cosa que vaya a la tienda → ciclo completo (tarea con archivo + revisor + ADR).
- **El código de producto lo escribe el `implementer` con Sonnet.** El arquitecto solo hace arreglos triviales de integración.
- El informe del implementador **no es una prueba**: el arquitecto vuelve a ejecutar `npm run check && npm run build`.
- Sin commit ni push salvo petición explícita de la persona.
- Comandos: `/orchestrate <feature o T-XXX>` · `/board` (estado del board).

## Definición de terminado

1. Los criterios de la tarea se cumplen y hay tests de la lógica nueva.
2. `npm run check && npm run build` en verde (repetido por quien cierra, no solo por quien implementa).
3. Sin permisos ni dependencias nuevas (o con ADR).
4. Docs al día si cambió un contrato, un límite o el comportamiento visible: `docs/features.md`, `docs/architecture.md`, ADR.
5. Si toca el navegador real: checklist de `docs/testing.md` ejecutada o indicada como pendiente. Si cambia el contenedor MP4 o el audio, probar el archivo **también en PotPlayer/VLC**, no solo en Chrome (ADR-0006).
6. Fila actualizada en `docs/tasks/BOARD.md`.
