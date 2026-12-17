# Pruebas

Dos niveles: lo **automático** (rápido, sin navegador) y lo **manual** (el navegador real). No hay e2e todavía (T-026),
así que el manual es obligatorio cuando se toca algo que depende del navegador.

## 1. Automáticas

```bash
npm run typecheck      # TypeScript estricto
npm test               # Vitest (fetch simulado, sin red)
npm run check          # las dos anteriores
npm run build          # el paquete debe compilar; revisa que el manifest no gane permisos
```

La CI (`.github/workflows/ci.yml`) ejecuta typecheck, tests y build en cada push y PR.

Qué cubren los tests: clasificación, parser HLS, motores de descarga (orden, reintentos, pausa, cancelación, AES),
cola, nombres de archivo, visibilidad de HLS, puntuación del título del player, borradores de nombre.
**No cubren:** `media-store.ts`, la orquestación de `background.ts`, `player-title-dom.ts`, el offscreen real,
`mux.js` con TS reales ni el popup.

## 2. Entorno manual

1. `npm run build` → `chrome://extensions` → Modo desarrollador → *Cargar descomprimida* → `.output/chrome-mv3`.
   Tras cada build, pulsa ⟳ en la tarjeta de la extensión (y recarga la pestaña de prueba).
2. Dónde mirar los logs:
   - **Service worker (background):** `chrome://extensions` → Video Grabber → *service worker* (Inspeccionar). Aquí salen los
     `console.warn` de HLS fallidos, con la URL enmascarada.
   - **Offscreen document:** `chrome://extensions` → Video Grabber → *Inspeccionar vistas* → `offscreen.html` (solo aparece mientras exista).
   - **Content script / título del player:** F12 en la pestaña, consola con nivel **Verbose**; busca `[video-grabber] título`.
   - **Popup:** clic derecho en el popup → Inspeccionar.
3. Para probar la **reactivación del service worker**: en la página del service worker pulsa *Detener* con descargas activas.

## 3. Medios de prueba públicos

> Son URLs de terceros y pueden cambiar o dejar de funcionar. Si alguna falla, actualiza este documento.

| Caso | Cómo probarlo |
|---|---|
| **HLS multi-calidad con TS** | Abre el [demo de hls.js](https://hlsjs.video-dev.org/demo/) y pega `https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8` |
| **HLS con fMP4** | En el mismo demo: `https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8` |
| **mp4 directo** | Abre en una pestaña `https://download.blender.org/peach/bigbuckbunny_movies/BigBuckBunny_320x180.mp4` y dale play |
| **Servidor con rangos propio** | `npx http-server` en una carpeta con un `.mp4` grande y abre `http://localhost:8080/archivo.mp4` |
| **Servidor SIN rangos** (fallback a una conexión) | Cualquier servidor que no responda `206` a `Range`; verifica en la pestaña Network |

Para lo que no se pueda reproducir con estos (live, DRM, audio separado), usa tu propio servicio de pruebas.

## 4. Checklist manual (copia esto en tu PR y marca lo que probaste)

**Detección**
- [ ] mp4 directo: aparece una entrada `DIRECT` con tamaño; el badge del icono muestra el conteo.
- [ ] HLS master: **una sola** entrada con selector de calidad (sin entradas de variantes ni "0 B").
- [ ] Navegar a otra página limpia la lista y el badge.
- [ ] Una playlist que no se puede leer **no** aparece en el popup; el warning sale en la consola del service worker.
- [ ] Un HLS live o con DRM aparece con su motivo y **sin** botón Descargar.

**Descarga**
- [ ] HLS: descarga completa; el `.mp4` se reproduce **con audio**; tamaño plausible.
- [ ] HLS con **audio separado** (master con `#EXT-X-MEDIA TYPE=AUDIO` con URI): el `.mp4` tiene sonido y la duración coincide con la del video. Pruébalo **en Chrome y también en PotPlayer o VLC**:
      Chrome perdona archivos que otros reproductores no (el HE-AAC sin parche se oía a 13–20× en PotPlayer). Señal de alarma: un contador que avanza mucho más rápido que el reloj.
- [ ] No aparecen entradas `init.mp4` de unos cientos de bytes en la lista de medios.
- [ ] Un título con emojis (✔️, 🔥) se guarda sin ellos y sin espacios dobles.
- [ ] En una pestaña de YouTube el popup muestra el aviso de sitio restringido, sin lista de medios ni botón Descargar.
- [ ] Con los permisos reducidos (sin `tabs`/`activeTab`) el título de la página y el nombre del archivo siguen saliendo bien.
- [ ] HLS con TS (mux.js) y con fMP4: ambos producen un `.mp4` reproducible.
- [ ] mp4 directo con servidor con rangos: ve 3 conexiones en Network y el archivo abre bien.
- [ ] Servidor sin rangos: cae a una conexión, con progreso, y se puede pausar.
- [ ] Cerrar el popup durante la descarga y reabrirlo: el progreso sigue ahí.

**Pausa, cola y limpieza**
- [ ] Pausar y reanudar (HLS, directo por rangos y una conexión): no repite lo bajado; la velocidad queda en 0 en pausa.
- [ ] Lanzar 5 descargas: 3 activas y 2 "En cola #1/#2"; al terminar o pausar una, la siguiente arranca sola.
- [ ] Cancelar una en cola y otra en pausa.
- [ ] Papelera: quita completadas/canceladas/error y **no** toca activas, en cola ni pausadas; la "x" individual igual.

**Nombre y título**
- [ ] Lápiz: despliega/pliega el campo; con nombre editado el lápiz se resalta y el campo aparece abierto al reabrir el popup.
- [ ] Nombre por defecto sigue a la calidad si no se editó; si se editó, no se pisa.
- [ ] Escribe `x.mp4` → `x.mp4` (sin duplicar), `x.exe` → `x.exe.mp4`, `CON` → `_CON.mp4`. Enter no descarga.
- [ ] En un sitio con player SPA: el título del episodio aparece en la cabecera y en el nombre; cambia al cambiar de episodio.

**Robustez**
- [ ] Detener el service worker con descargas activas: ninguna queda "colgada" (se marca error con mensaje).
- [ ] Cerrar la pestaña de origen durante una descarga: no hay errores en las consolas.

**Errores, reintentos y ciclo de vida** (añadidos tras la revisión T-007)
- [ ] 403 a mitad de un directo grande: en la consola de `offscreen.html` aparece el `console.warn` con la URL **enmascarada** y sin cookies; bajan los hilos; el mensaje final habla de sesión/token.
- [ ] **Reintentar** tras ese error: la pestaña Network solo muestra peticiones de los trozos que faltan; el archivo final abre bien y pesa lo esperado.
- [ ] Volver a reproducir el video (URL nueva con otro token) y reintentar: usa la URL nueva y termina; si el tamaño no coincide, falla con mensaje claro.
- [ ] Cortar la red a mitad de un directo: tras el timeout y los reintentos queda en error (reintentable) y el cupo se libera; **no** debe decir "Cancelada".
- [ ] Matar el offscreen (Inspeccionar vistas → cerrar) con una descarga pausada y reanudarla: sale "El motor de descarga se reinició…" y la cola avanza.
- [ ] Pausar justo al terminar una descarga grande (fase de ensamblado): no queda "Pausada".
- [ ] Con el service worker dormido (`chrome://serviceworker-internals` → Stop), doble clic rápido en Descargar: una sola descarga.
- [ ] Una URL que termina en `.hta` (o sin extensión) se guarda como `.mp4`; un directo sin extensión con `Content-Type: video/webm` se guarda `.webm` y el popup muestra la misma extensión.
- [ ] Limpiar la lista con un error reintentable: el offscreen se cierra cuando ya no queda nada. Reintentar pasados 10 minutos: avisa de que empieza de cero.

**Regresión final**
- [ ] `npm run check && npm run build` en verde y manifest sin permisos nuevos.

## 5. Plantilla para reportar resultados en un PR

```
Navegador/versión:
Sistema operativo:
Probado: (marca arriba)
No probado / por qué:
Hallazgos:
```
