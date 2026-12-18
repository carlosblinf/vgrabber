# Política de privacidad — Video Grabber

_Última actualización: 2026-12-18_

## Resumen

Video Grabber **no recopila, almacena de forma permanente ni transmite ningún dato personal**. Todo ocurre en tu navegador.
No hay servidores propios, cuentas, analítica ni publicidad.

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
- No se vende ni se comparte ningún dato con terceros.
- No se usan los datos para fines ajenos a la función de la extensión (detectar y descargar los medios que tú eliges), ni para publicidad, ni para evaluar tu solvencia o préstamos.
- No se ejecuta código descargado de internet.
- No se guarda nada con `storage.local` ni `storage.sync`.
- Ninguna persona lee tus datos: no salen de tu navegador.

## Permisos

- **Acceso a todos los sitios y observación de la red (`webRequest`):** únicamente para encontrar los videos que tú estás viendo en la pestaña. Las direcciones detectadas no salen de tu equipo.
- **Descargas (`downloads`):** para guardar el archivo en tu carpeta de descargas.
- **Almacenamiento (`storage`):** solo `storage.session`, temporal, para recordar la lista de la sesión actual.
- **Documento fuera de pantalla (`offscreen`):** para ensamblar las descargas de streaming sin bloquear el navegador.

Para evitar problemas con los términos de uso, la extensión no detecta ni descarga contenido de algunos sitios restringidos.

## Uso responsable

La extensión no elude el DRM. Descarga solo contenido que tengas derecho a guardar. Eres responsable del uso que hagas de ella.

## Cambios y contacto

Si esta política cambia, se actualizará aquí y en la ficha de la tienda, con una nueva fecha.
Contacto: [carlosblinf@gmail.com](mailto:carlosblinf@gmail.com)
