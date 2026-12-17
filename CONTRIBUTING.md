# Cómo colaborar

¡Gracias por querer ayudar! Este documento es para **personas** y para **agentes de IA**. Si solo quieres probar la
extensión, mira el [README](README.md).

## 1. Entender el proyecto en 10 minutos

1. [README.md](README.md): qué es y cómo probarla.
2. [docs/features.md](docs/features.md): qué hace y qué no.
3. [docs/architecture.md](docs/architecture.md): los 4 contextos (background, offscreen, content, popup) y cómo se hablan.
4. [docs/tasks/BOARD.md](docs/tasks/BOARD.md): qué está hecho y qué se puede coger.
5. [docs/adr/](docs/adr/): por qué se decidió cada cosa grande.

## 2. Preparar el entorno

Necesitas **Node 22 o superior**, **npm** y un navegador basado en Chromium (Chrome, Brave o Edge).

```bash
git clone <url-del-repo>
cd video-grabber-ext
npm install
npm run check        # tipos + tests: debe pasar antes de tocar nada
```

**Cargar la extensión** (dos formas):

- **Build + cargar a mano** (la más fiable): `npm run build`, luego `chrome://extensions` → *Modo desarrollador* →
  *Cargar descomprimida* → carpeta `.output/chrome-mv3`. Tras cada cambio, `npm run build` y pulsa ⟳ en la extensión.
- **Modo desarrollo** con recarga automática: `npm run dev` (WXT abre un navegador con la extensión cargada).

## 3. Cómo probar

| Qué | Cómo |
|---|---|
| Tipos + tests unitarios | `npm run check` |
| Compila el paquete de producción | `npm run build` |
| Comportamiento en el navegador real | Checklist manual en [docs/testing.md](docs/testing.md) (con streams públicos de prueba) |

Los tests usan `fetch` simulado: **nunca red real**. Lo que depende del navegador (offscreen, service worker,
transmux con TS reales) solo se comprueba a mano; en tu PR indica qué probaste y en qué navegador.

## 4. Elegir qué hacer

- Mira el [board](docs/tasks/BOARD.md). Las tareas `todo` sin dependencias pendientes están disponibles.
- Para algo nuevo, abre primero un *issue* y cuéntalo: los cambios en **permisos, dependencias o mensajes** necesitan
  un ADR (`docs/adr/`) antes de escribir código.
- Un bug reproducible con pasos claros es siempre bienvenido. Plantillas en `.github/ISSUE_TEMPLATE/`.

## 5. Flujo de trabajo

1. *Fork* y rama desde `main`: `feat/…`, `fix/…`, `docs/…`.
2. Cambios pequeños y enfocados, **con tests** para la lógica nueva.
3. Antes de abrir el PR: `npm run check && npm run build` en verde, y comprueba que el manifest no ganó permisos.
4. Commits con [Conventional Commits](https://www.conventionalcommits.org/): `feat: …`, `fix: …`, `docs: …`, `test: …`, `chore: …`.
5. Abre el PR con la plantilla. La CI ejecuta tipos, tests y build; debe pasar.
6. Si cambiaste comportamiento visible: actualiza `docs/features.md`. Si cambiaste un contrato o un límite:
   `docs/architecture.md` y el ADR correspondiente. Marca la fila en el board.

## 6. Convenciones de código

- TypeScript estricto, sin `any`. Los mensajes entre contextos están **solo** en `src/lib/types.ts`.
- Lógica en **funciones puras** dentro de `src/lib/` con su `*.test.ts` al lado; lo que toca `chrome.*` o el DOM, lo mínimo.
- Textos de interfaz en español. Sin telemetría ni llamadas a terceros. Sin URLs/IPs/nombres privados en el repo
  (fixtures con `example.com` y `192.0.2.x`).
- Detalle completo y la lista de lo prohibido: [CLAUDE.md](CLAUDE.md).

## 7. Colaborar con agentes de IA (Claude Code u otros)

El repo está preparado para trabajar con agentes:

- **Contexto permanente:** [CLAUDE.md](CLAUDE.md). Léelo siempre antes de tocar código.
- **Arnés (3 roles):** `.claude/agents/` (arquitecto, implementador, revisor). Explicado en [docs/harness.md](docs/harness.md),
  incluida la **variante liviana** que usa este proyecto.
- **Comandos de Claude Code:** `/orchestrate <feature o T-XXX>` para una iteración completa; `/board` para ver el estado.
- **Reglas para cualquier agente:** el informe de un agente no es una prueba, vuelve a ejecutar `npm run check && npm run build`;
  dilo explícitamente si algo no se pudo probar en un navegador real; sin commits ni push sin que la persona lo pida;
  nada de código específico de un sitio fuera de `src/lib/title-selectors.ts`.
- Si trabajas con otra herramienta (Cursor, Copilot, etc.), las mismas reglas de `CLAUDE.md` aplican.

## 8. Lo que NO aceptamos

- Elusión de **DRM** o de protecciones técnicas de contenido.
- Telemetría, analítica, anuncios, código remoto o llamadas a servidores de terceros.
- Permisos o dependencias nuevas sin ADR.
- Código que apunte a un sitio concreto fuera del mapa de selectores de título.
- Funciones pensadas para vulnerar los términos de un servicio o los derechos de autor.

## 9. Reportar un bug o un problema de seguridad

- **Bug:** abre un issue con la plantilla (navegador y versión, URL de ejemplo o tipo de medio, pasos, qué esperabas y qué pasó, logs de la
  consola del service worker). **Quita los tokens de las URLs** antes de pegarlas.
- **Seguridad:** no abras un issue público; sigue [SECURITY.md](SECURITY.md).

## 10. Trato entre personas

Sé respetuoso y constructivo. Críticas al código, nunca a las personas. Las decisiones técnicas se discuten en los issues/PR
con argumentos y, si son grandes, se dejan escritas en un ADR.

## 11. Licencia

Al contribuir aceptas que tu aportación se publique bajo la licencia [MIT](LICENSE) del proyecto.
