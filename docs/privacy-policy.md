# Política de privacidad — Video Grabber

> **BORRADOR.** Antes de publicarla hay que completar el correo de contacto, alojarla en una URL pública
> (p. ej. GitHub Pages) y revisarla con quien sea el publicador legal de la extensión. Ver T-013 en el [board](tasks/BOARD.md).

_Última actualización: 2026-12-17_

## Resumen

Video Grabber **no recopila, almacena de forma permanente ni transmite ningún dato personal**. Todo ocurre en tu navegador.

## Qué datos toca la extensión y para qué

| Dato | Para qué | Dónde queda |
|---|---|---|
| URLs y cabeceras de las respuestas de red de las pestañas | Detectar videos y audios (archivos y listas de streaming) | En memoria y en `chrome.storage.session` (se borra al cerrar el navegador). **No** se envía a nadie |
| Elementos `<video>`/`<audio>` y título de la página o del reproductor | Mostrar la lista y sugerir el nombre del archivo | Igual que arriba |
| Nombre de archivo que escribes | Nombrar la descarga | Borrador en `chrome.storage.session` hasta que descargas o cierras la pestaña |
| Contenido de los videos | Descargarlos | Se baja **directamente desde el sitio a tu equipo**. No pasa por ningún servidor nuestro |
| Cookies del sitio | Se envían al propio sitio al pedirle el video, como haría el navegador | No se leen, copian ni guardan |

## Lo que NO hacemos

- No hay servidores propios ni cuentas.
- No hay analítica, telemetría, publicidad ni rastreo.
- No se vende ni comparte ningún dato con terceros.
- No se ejecuta código descargado de internet.
- No se guarda nada con `storage.local` ni `storage.sync`.

## Permisos

Detalle y motivos en [architecture.md](architecture.md#5-permisos-del-manifest-y-por-qué). En resumen: se necesita observar
la red de las pestañas (`webRequest` y acceso a todos los sitios) únicamente para encontrar los videos que tú estás viendo.

## Uso responsable

La extensión no elude el DRM. Descarga solo contenido que tengas derecho a guardar. Eres responsable del uso que hagas de ella.

## Cambios y contacto

Si esta política cambia, se actualizará aquí y en la ficha de la tienda.
Contacto: **[correo de contacto por completar]**
