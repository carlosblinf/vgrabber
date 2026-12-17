# Política de seguridad

## Reportar una vulnerabilidad

**No abras un issue público.** Usa el reporte privado de GitHub (*Security → Report a vulnerability*) del repositorio.
Incluye: qué es, cómo reproducirlo, versión afectada e impacto estimado. Quita cualquier token o cookie real de lo que adjuntes.

Respondemos en cuanto es posible, normalmente en pocos días, y te avisamos cuando haya corrección.

## Alcance

Nos interesan especialmente:
- Una página web que consiga que la extensión descargue, consulte o ejecute algo que no debería (URLs no `http(s)`, rutas en el nombre de archivo, inyección en el popup).
- Fugas de URLs con tokens, cookies o datos de la persona hacia logs, otros sitios o cualquier tercero.
- Cualquier cosa que haga que la extensión envíe datos fuera del navegador (no debería existir).
- Mensajes entre contextos que se puedan falsear desde una página.

Fuera de alcance: descargas de contenido protegido por DRM (la extensión no las soporta) y problemas de los sitios de terceros.

## Versiones con soporte

Solo la última versión publicada.
