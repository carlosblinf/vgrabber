# ADR-0005 — Permisos mínimos y política de contenido para la Chrome Web Store

- **Estado:** aceptada (2026-12-17; la persona dio el visto bueno para implementar T-012 y T-014)
- **Fecha:** 2026-12-17

## Contexto
La extensión pide `webRequest`, `downloads`, `storage`, `tabs`, `activeTab`, `offscreen` y `host_permissions: <all_urls>`
(justificación en [architecture.md](../architecture.md#5-permisos-del-manifest-y-por-qué)). `<all_urls>` junto a `webRequest`
dispara una revisión manual más profunda en la Chrome Web Store. Además, la tienda es estricta con extensiones que
facilitan descargar contenido de sitios cuyos términos lo prohíben (el caso típico es YouTube) y con la elusión de DRM.

## Decisión (propuesta)
1. **No se añaden permisos** sin ADR. Se quitan `tabs` y `activeTab` (T-014): con `<all_urls>` sobran. Permisos resultantes: `webRequest`, `downloads`, `storage`, `offscreen` + `<all_urls>`.
2. **Sin DRM:** se detecta y se informa, nunca se elude (ya implementado).
3. **Sitios restringidos:** la extensión **no detecta ni ofrece descargas** en una lista corta de dominios cuyos términos
   prohíben la descarga (empezando por YouTube), mostrando un aviso. La lista vive en un solo archivo, editable.
4. **Sin telemetría ni código remoto.** La política de privacidad ([privacy-policy.md](../privacy-policy.md)) lo declara.
5. El texto de la ficha describe el propósito único: "detectar y guardar videos y audios que la persona ya está viendo y tiene derecho a guardar".

## Alternativas consideradas
- **Sin lista de bloqueo:** más simple, pero alto riesgo de rechazo y de retirada de la tienda.
- **Publicar solo fuera de la tienda (GitHub releases, instalación manual):** válido como plan B si la revisión rechaza la extensión.
- **`optional_host_permissions` (pedir acceso por sitio):** reduciría la revisión pero cambia mucho la experiencia (hay que conceder cada sitio); evaluable en T-014.

## Consecuencias
- Positivas: mayor probabilidad de aprobación; mensaje claro sobre uso responsable.
- Negativas / riesgos: menos funcionalidad en sitios bloqueados; hay que mantener la lista.
- Revertir: quitar el filtro (pierde elegibilidad para la tienda).

## Implementación (T-012 y T-014, 2026-12-17)
- **Lista:** `RESTRICTED_DOMAINS` en `src/lib/restricted-sites.ts` (único sitio editable): `youtube.com`, `youtube-nocookie.com`, `youtu.be`, `googlevideo.com`, `ytimg.com`.
  Cada entrada cubre el dominio **y sus subdominios**; no cubre dominios que solo terminan igual (`notyoutube.com`) ni `youtube.com.evil.example`.
- **Dónde se aplica (defensa en profundidad):** el medio se descarta si su URL **o** la de la pestaña es restringida (`webRequest`, `reportMedia`, análisis HLS);
  además `startHls`/`startDirect` rechazan la descarga (medio, pestaña, URL guardada y **audio** de la variante) con «Este sitio no está permitido (términos de uso del sitio)»,
  aunque el popup no lo oculte. El popup solo muestra el aviso; no decide nada.
- **Permisos:** se quitan `tabs` y `activeTab`. Con `<all_urls>` ya se leen `tab.url`/`tab.title` y `tabs.get/query/sendMessage/onUpdated/onRemoved` no los requieren.
  Permisos finales: `webRequest`, `downloads`, `storage`, `offscreen` + `<all_urls>`. `optional_host_permissions` se **descartó por ahora** (cambia demasiado la experiencia).
- **Límites conocidos** (T-030 en el board): los segmentos de un media playlist que apunten a otro dominio restringido no se comprueban en el offscreen; al navegar a
  `chrome://newtab` o `file://` sin acceso no llega `changeInfo.url` y el estado de la pestaña no se limpia.
- **Aceptación:** la persona dio el visto bueno para implementar la propuesta tal cual; revisión independiente (Opus): APPROVED sin bloqueantes.
