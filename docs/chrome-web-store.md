# Publicar en la Chrome Web Store

Guía paso a paso. Está escrita desde lo que se sabe de la tienda a fecha 2026-12; **las políticas y el panel cambian**:
antes de enviar, contrasta lo marcado con ⚠️ con las [políticas del programa para desarrolladores](https://developer.chrome.com/docs/webstore/program-policies)
y el panel de desarrollador.

## 0. Estado actual y qué falta antes de enviar

| Requisito | Estado | Tarea |
|---|---|---|
| Revisión de código independiente | hecha; bloqueantes resueltos en T-010 (APPROVED en la ronda 2); quedan pruebas manuales | T-007, T-010 |
| Iconos 16/32/48/128 en el manifest | hechos (`public/icon`); diseño aprobado | T-011 |
| Capturas de pantalla y tile promocional | generadas en `store/out` (3 capturas 1280×800, tile 440×280, marquee 1400×560); diseño aprobado | T-011 |
| Política de privacidad en una URL pública | texto final (es/en) con correo; sitio listo en `site/`; falta publicar el repo y activar Pages | T-013 |
| Lista de sitios restringidos (YouTube…) | hecha (`src/lib/restricted-sites.ts`); falta probar en Chrome | T-012, [ADR-0005](adr/0005-permisos-y-politica-de-contenido.md) |
| Justificaciones de permisos | `tabs`/`activeTab` quitados; textos abajo | T-014 |
| Tests de la orquestación | falta | T-015 |
| Release (versión, changelog, zip probado en perfil limpio) | falta | T-017 |

## 1. Qué hace la persona y qué hacen los agentes

| La persona (nadie más puede) | Los agentes pueden preparar |
|---|---|
| Crear la cuenta de desarrollador y **pagar la cuota única de US$ 5** | Iconos y capturas (con tu aprobación del diseño) |
| Activar la **verificación en dos pasos** en esa cuenta Google (obligatoria para publicar) | Textos de la ficha, justificaciones, política de privacidad |
| Declarar si eres **comerciante (trader)** o no (obligatorio para distribuir en la UE) y, si lo eres, dar dirección y teléfono (se publican) | Lista de sitios restringidos, tests, CI, zip |
| Elegir **correo de contacto** público y **dónde alojar** la política de privacidad | Checklist de pruebas previas |
| Decidir el **nombre** definitivo y la licencia | |
| Subir el zip, completar el panel y pulsar **Enviar a revisión** | |

## 2. Cuenta de desarrollador

1. Ve al [panel de desarrolladores de Chrome Web Store](https://chrome.google.com/webstore/devconsole) con la cuenta Google que será la publicadora.
2. Activa la verificación en dos pasos en esa cuenta.
3. Acepta el acuerdo y paga la cuota de registro única (US$ 5).
4. En *Cuenta*: nombre del publicador, correo de contacto (se **verifica**) y declaración de **trader / non-trader**.
5. Opcional pero recomendable: crear un **grupo de publicadores** si más de una persona gestionará la extensión.

## 3. Antes de empaquetar

- **Nombre:** comprueba que "Video Grabber" no está ya en la tienda y que no choca con una marca. **No uses "Video DownloadHelper"** ni sus
  variantes en el nombre, la descripción ni las palabras clave (suplantación/marca). Si hace falta, cambia `name` en `wxt.config.ts`.
- **Iconos** (T-011): PNG 16, 32, 48 y 128 px, declarados en el manifest (WXT toma `public/icon/*.png`). El de 128 px es también el icono de la ficha. Se generan desde `store/icon.svg` con `node store/build-assets.mjs` (ver [store/README.md](../store/README.md)).
- **Versión:** súbela en `package.json` (WXT la usa para el manifest). Cada subida a la tienda necesita una versión **mayor** que la anterior.
- **Verificación:** `npm run check && npm run build`; carga `.output/chrome-mv3` en un **perfil limpio** de Chrome y recorre la
  [checklist manual](testing.md). Sin errores en la consola del service worker.
- **Sin código remoto:** la extensión no carga scripts de internet ni usa `eval` (requisito de MV3 y de la tienda).

## 4. Empaquetar

```bash
npm run zip        # genera .output/video-grabber-ext-<versión>-chrome.zip
```

Sube **ese zip** (no la carpeta). Desempaquétalo una vez y pruébalo cargado a mano antes de enviarlo.

## 5. Ficha de la tienda (pestaña *Store listing*)

| Campo | Requisito |
|---|---|
| Nombre | El del manifest |
| Resumen | Máx. 132 caracteres. Ej.: "Detecta y guarda los videos y audios que estás viendo: archivos directos y streaming HLS." |
| Descripción | Qué hace, **qué no hace** (no elude DRM, no funciona en X), uso responsable. Sin promesas falsas ni palabras clave de relleno |
| Categoría | *Productividad* o *Herramientas* |
| Icono | 128×128 PNG |
| Capturas | 1 a 5, **1280×800** (o 640×400) |
| Tile promocional pequeño | 440×280 (recomendado ⚠️ verifica si el panel lo exige) |
| Idioma(s) | Español y, si T-016 está hecha, inglés |

## 6. Pestaña *Privacy*

1. **Propósito único** (una frase): *"Detectar y guardar los videos y audios que la persona está viendo en la pestaña actual."*
2. **Justificación de cada permiso** (copia y ajusta; están razonadas en [architecture.md](architecture.md#5-permisos-del-manifest-y-por-qué)):
   - `webRequest`: "Observar las respuestas de red de las pestañas para detectar archivos y listas de streaming de video/audio. No bloquea ni modifica peticiones."
   - Acceso a todos los sitios (`<all_urls>`): "Los videos pueden estar en cualquier dominio; hay que poder observar y pedir esos medios en el sitio que la persona está viendo. No se leen datos personales ni se transmiten."
   - `downloads`: "Guardar en el equipo el archivo que la persona decide descargar."
   - `storage`: "Guardar temporalmente (solo durante la sesión) la lista de medios y el estado de las descargas, porque el service worker de MV3 se apaga."
   - (`tabs` y `activeTab` ya no se piden.)
   - `offscreen`: "Ejecutar en un documento oculto la descarga y el ensamblado de los segmentos, que no pueden hacerse en el service worker."
3. **Uso de datos:** declara lo que realmente ocurre. Hoy: **no se recopila ni se transmite** ningún dato del usuario. Marca las tres
   certificaciones solo si siguen siendo ciertas. Revisa el formulario con cuidado porque la extensión *lee* contenido de las páginas
   (localmente) y eso se pregunta explícitamente.
4. **Política de privacidad:** URL pública `https://carlosblinf.github.io/vgrabber/privacy/` (T-013; fuente: [privacy-policy.md](privacy-policy.md) y [privacy-policy.en.md](privacy-policy.en.md)).
5. **Código remoto:** "No".

## 7. Riesgos de rechazo y cómo reducirlos

Una extensión que pide `<all_urls>` junto con `webRequest` pasa por **revisión manual más profunda**: puede tardar de unos días a
varias semanas. Las causas habituales de rechazo para este tipo de extensión:

1. **Facilitar la descarga de contenido de sitios cuyos términos la prohíben** (el caso típico es YouTube) o de contenido con derechos
   sin permiso ⚠️ (revisa la política de *Spam y funcionalidad mínima* y la de *Propiedad intelectual*). Mitigación: T-012 (lista de sitios
   restringidos con aviso), descripción honesta y sin mencionar sitios protegidos como reclamo.
2. **Permisos excesivos o mal justificados.** Mitigación: textos de la sección 6 y T-014.
3. **Descripción engañosa** o que promete lo que no hace (DRM, "cualquier sitio").
4. **Política de privacidad ausente o que no coincide** con el comportamiento real.
5. **Marca registrada** en nombre/descripción/palabras clave.
6. **Funcionalidad rota** en la revisión: prueba el zip en un perfil limpio.

Si la tienda rechaza, el mensaje indica el motivo y el proceso de apelación. **Plan B:** distribuir el zip por GitHub Releases
(instalación manual con "Cargar descomprimida") y/o publicar en **Edge Add-ons** (acepta el mismo paquete).

## 8. Enviar y publicar

1. En el panel: *Add new item* → sube el zip.
2. Completa *Store listing*, *Privacy* y *Distribution*.
3. **Visibilidad:** empieza por **No listada (Unlisted)** o **Privada con probadores de confianza** para una beta; pasa a **Pública** cuando esté estable.
4. **Distribución:** países (si eres trader y distribuyes en la UE, tus datos se muestran) y, opcionalmente, *Publicar más tarde* para controlar el momento.
5. *Submit for review*. La publicación es automática al aprobarse (o manual si elegiste publicar más tarde).
6. Los cambios posteriores (nueva versión) vuelven a pasar por revisión; sube siempre una versión mayor.

## 9. Después de publicar

- Responde a las reseñas y al correo de contacto.
- Cada versión: actualizar CHANGELOG, `npm run zip`, probar el zip, subirlo.
- Vigila los avisos del panel (cambios de política) y mantén la política de privacidad y las justificaciones alineadas con el código.
- Considera *despliegue gradual* (porcentaje de usuarios) en actualizaciones grandes.

## 10. Otros navegadores

- **Edge:** el mismo paquete suele valer; se publica en Microsoft Edge Add-ons (T-027).
- **Firefox:** requiere cambios: la API `offscreen` no existe, hay que mover los motores a una página de fondo (T-027). `wxt zip -b firefox`.
