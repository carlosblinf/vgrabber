# T-010a + T-010c — Carrera de carga en frío y extensión de archivo controlada por la página

- **Estado:** done
- **Capa:** background / lib
- **Depende de:** ninguna
- **Feature / ADR:** hallazgos 1 y 3 de la revisión T-007 (ver [BOARD.md](BOARD.md#hallazgos-de-la-revisión-inicial-t-007)); [architecture.md §3](../architecture.md)

## Contexto
La revisión independiente encontró dos bugs bloqueantes. (a) `load()` en `src/lib/downloads.ts` y `src/lib/media-store.ts` no memoiza la
promesa en curso: con la caché vacía (service worker recién despertado), dos llamadas concurrentes hacen dos `storage.session.get` y la segunda
pisa la caché con un snapshot viejo; se pierden medios o parches de estado y se cuelan descargas duplicadas con un doble clic.
(c) La extensión del archivo guardado sale de la URL (`directExtension` acepta cualquier cosa de ≤5 caracteres): una página puede
hacer que se guarde `x.hta`, `x.exe` o `video.php`.

## Criterios de aceptación

### T-010a — Carga en frío
- [ ] En `downloads.ts` la carga de la caché se memoiza (`loading ??= ...`): N llamadas concurrentes con caché vacía producen **una** lectura de `storage.session` y todas ven el mismo objeto.
- [ ] En `media-store.ts` ocurre lo mismo **por pestaña** (mapa de promesas por `tabId`); `clearTab` limpia caché y promesa pendiente de esa pestaña.
- [ ] Si la lectura falla (rechazo de la promesa), el siguiente intento vuelve a leer (no se queda cacheado el fallo).
- [ ] Tests con `chrome.storage.session` simulado (`vi.stubGlobal('chrome', …)`): (1) dos `addMedia` concurrentes sobre una pestaña con caché fría conservan **ambos** medios; (2) un `patch` y un `reconcile`/lectura concurrentes en `downloads` no pierden el parche; (3) el fallo de lectura no queda cacheado; (4) una sola llamada a `get` para N llamadas concurrentes.
- [ ] Si hace falta, exporta una función `__resetForTests()` (documentada) para limpiar estado de módulo entre tests.

### T-010c — Extensión de archivo segura
- [ ] `directExtension` deja de aceptar cualquier extensión de la URL: solo una **lista blanca de medios** (`mp4, m4v, webm, mkv, mov, mp3, m4a, aac, ogg, oga, ogv, opus, wav, flac`). Si la URL no trae una de ellas, se deriva del `Content-Type` del medio (mapa explícito: `video/mp4→mp4`, `video/webm→webm`, `video/x-matroska→mkv`, `video/quicktime→mov`, `audio/mpeg→mp3`, `audio/mp4→m4a`, `audio/aac→aac`, `audio/ogg→ogg`, `audio/wav|audio/x-wav→wav`, `audio/flac→flac`, …); si tampoco, `mp4`. Nunca una extensión fuera de la lista (`hta`, `exe`, `bat`, `scr`, `lnk`, `vbs`, `php`, `js`, `html`… ⇒ jamás).
- [ ] El `Content-Type` llega a la decisión: el background lo toma del medio ya guardado (por `mediaId`/URL) al iniciar la descarga; el popup muestra **la misma** extensión fija que luego se usará (misma función, mismos argumentos).
- [ ] `reportMedia` (mensajes del content script): solo acepta URLs `http:`/`https:` (rechaza `data:`, `file:`, `javascript:`, `chrome-extension:`, `ftp:`, etc.; `blob:` sigue gestionándose como aviso, no como medio descargable). Una URL `http(s)` sin extensión reconocible **sí** se acepta (es un `<video src>` legítimo), pero su extensión de guardado sale de la lista blanca o del Content-Type, así que `x.hta` se guarda como `.mp4`.
- [ ] El saneado de nombres elimina de nombre base caracteres de control (U+0000–U+001F, U+007F), de **dirección bidi** (U+202A–U+202E, U+2066–U+2069), de **ancho cero** (U+200B–U+200F, U+2060, U+FEFF) y separadores de línea (U+2028/2029). Si tras sanear queda vacío se usa el nombre por defecto (ya existente).
- [ ] Tests: `directExtension` con `.exe/.hta/.php/.js/.html` y query strings (`?x=.exe`) → `mp4` o la del Content-Type; con extensiones válidas en mayúsculas (`.MP4`); `reportMedia` con esquemas inválidos; saneado con caracteres bidi/zero-width/control y con RTL override (`gpj.exe` invertido).
- [ ] `npm run check && npm run build` en verde; el manifest **sin permisos nuevos**.

## Archivos permitidos
- `src/lib/downloads.ts` (modificar), `src/lib/media-store.ts` (modificar)
- `src/lib/downloads.test.ts` (crear), `src/lib/media-store.test.ts` (crear)
- `src/lib/filename.ts` y `src/lib/filename.test.ts` (modificar)
- `src/lib/classify.ts` y `src/lib/classify.test.ts` (modificar, si hace falta)
- `src/lib/types.ts` (solo si hace falta para pasar el Content-Type; mínimo)
- `entrypoints/background.ts` (solo el handler de `reportMedia`, el inicio de descargas directas y el uso de `directExtension`)
- `entrypoints/popup/App.tsx` (solo la extensión fija mostrada para directos)

## Contratos e interfaces
- `directExtension(url: string, contentType?: string): string` — siempre devuelve un elemento de la lista blanca.
- Los mensajes y estados de `types.ts` no cambian salvo lo imprescindible; documéntalo en el informe si cambia algo.

## Plan de pruebas
- Feliz: dos `addMedia` concurrentes en frío → 2 items; `x.MP4` → `mp4`; `Content-Type: video/webm` sin extensión → `webm`.
- Borde: URL con `?f=a.exe`; `Content-Type` con parámetros (`video/mp4; codecs=…`); caché que falla una vez y funciona luego.
- Error: esquema `javascript:` rechazado; nombre compuesto solo de caracteres invisibles → nombre por defecto.

## Fuera de alcance
- Ciclo de vida del offscreen, timeouts y error 403 (tarea T-010b-d). No tocar `entrypoints/offscreen/*`, `direct-download.ts` ni `hls-download.ts`.
- Validar el `sender` de los mensajes (T-018).

---

## Informe del implementador
_Lo completa el implementador._
```
Estado: hecho (pendiente de revisión). Prueba en Chrome real: NO realizada.
Archivos modificados: src/lib/downloads.ts, src/lib/media-store.ts, src/lib/filename.ts, src/lib/filename.test.ts,
  src/lib/classify.ts (isHttpUrl, export normalizeType), src/lib/classify.test.ts, entrypoints/background.ts
  (startDirect, reportMedia), entrypoints/popup/App.tsx (3 líneas). types.ts sin cambios.
Tests añadidos: downloads.test.ts (5), media-store.test.ts (5), filename.test.ts (+7: lista blanca, Content-Type, bidi/zero-width/control,
  RTL override, nombre solo invisible), classify.test.ts (+2: isHttpUrl).
Comandos ejecutados y resultado: npx tsc --noEmit OK; npx vitest run 12 archivos / 112 tests OK; npm run build OK.
  manifest.json sin permisos nuevos (webRequest, downloads, storage, tabs, activeTab, offscreen; host <all_urls>), igual que antes.
Decisiones tomadas:
- load() memoizado con `loading ??=`; `await Promise.resolve()` previo al get evita que un throw síncrono deje un rechazo cacheado.
- media-store: mapa `pending` por tabId; clearTab lo borra y una lectura en vuelo ya invalidada no cachea (devuelve estado vacío).
- directExtension(url, contentType?) reemplaza el 2.º parámetro `fallbackExt`; suggestFilename(url, title, contentType?) igual.
  Popup HLS sin título mostraba `suggestFilename(url,'','m3u8')`; ahora `${defaultDirectBase(url)}.m3u8` (mismo resultado visible).
- startDirect busca el medio por URL en la pestaña activa (como startHls) para tomar su contentType.
- Caracteres invisibles se ELIMINAN (antes los de control pasaban a '_'); el resto de inválidos de Windows siguen pasando a '_'.
- reportMedia: `isHttpUrl` (URL parseada, protocolo http/https) antes de cualquier ingest; se quitó la rama muerta duplicada.
Dudas / riesgos:
- Si el medio se descargó en una pestaña que ya no es la activa, startDirect no halla el contentType y cae a mp4 (el popup muestra
  la misma extensión, pues usa el item de su propia pestaña; solo difiere si la pestaña cambia entre abrir popup y descargar).
- A mano: doble clic rápido en Descargar con service worker dormido (una sola descarga); directo sin extensión con Content-Type
  video/webm (popup y archivo guardado dicen .webm); URL `x.hta` se guarda .mp4; nombre con RTL override en Chrome real.
```

## Revisión
```
Veredicto: APPROVED (revisada junto con T-010b-d en 2 rondas; sin bloqueantes propios)
Bloqueantes: ninguno
No bloqueantes: el test de reportMedia prueba la función pura isHttpUrl, no el handler; saneado C1/U+061C añadido en la ronda 2; carrera previa de clearTab/addMedia -> T-019
Verificación: npm run check ✔ · npm run build ✔ · manifest sin permisos nuevos ✔ · revisor Opus (solo lectura) 2026-12-17
```
