# Video Grabber

Extensión de Chrome (Manifest V3) que **detecta videos y audios de la pestaña actual y permite descargarlos**,
al estilo de Video DownloadHelper. Funciona con archivos directos (mp4, webm, mp3…) y con streaming
**HLS** (`.m3u8`), que ensambla y entrega como `.mp4`.

> **Estado: alfa (v0.1.0).** Funciona y se prueba a mano en Chrome/Brave, pero aún no está publicada en la
> Chrome Web Store. Ver el [board](docs/tasks/BOARD.md) para lo que falta.

## Qué hace

- Detecta medios en la red y en el DOM; una sola entrada por video, con selector de calidad en HLS.
- Descarga HLS (TS y fMP4, AES-128) → `.mp4`; archivos directos con **3 hilos** por rangos si el servidor lo permite.
- **Pausar / reanudar / cancelar**, cola de **3 descargas simultáneas**, progreso y velocidad.
- **Renombrar** antes de descargar (la extensión no se toca) y lectura del **título del episodio** desde el player.
- Todo es local: sin servidores propios, sin telemetría, sin cuentas.

Detalle completo y límites (audio separado, live, DRM, DASH, memoria): [docs/features.md](docs/features.md).

## Uso responsable

Descarga solo contenido tuyo, de dominio público o que tengas permiso de guardar. La extensión **no** salta
DRM y no está pensada para sitios cuyos términos prohíben la descarga. Eres responsable del uso que le des.

## Probarla (desde el código fuente)

Requisitos: **Node 22 o superior** y Chrome (o Brave/Edge).

```bash
npm install
npm run build
```

1. Abre `chrome://extensions` y activa el **Modo desarrollador**.
2. **Cargar descomprimida** → elige la carpeta `.output/chrome-mv3`.
3. Abre una página con video, dale play y pulsa el icono de la extensión.

Para desarrollar con recarga automática: `npm run dev`. Pruebas y checklist manual: [docs/testing.md](docs/testing.md).

## Documentación

| Documento | Para qué |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | **Cómo colaborar** (humanos y agentes), flujo de PR, convenciones |
| [docs/features.md](docs/features.md) | Qué hace y qué no hace |
| [docs/architecture.md](docs/architecture.md) | Cómo está construida, mensajes, estados, permisos |
| [docs/adr/](docs/adr/) | Decisiones técnicas y su porqué |
| [docs/tasks/BOARD.md](docs/tasks/BOARD.md) | Qué está hecho y el backlog |
| [docs/testing.md](docs/testing.md) | Tests automáticos y checklist manual |
| [docs/harness.md](docs/harness.md) | Cómo se desarrolla con agentes de IA (Claude Code) |
| [docs/chrome-web-store.md](docs/chrome-web-store.md) | Guía para publicar en la Chrome Web Store |
| [docs/privacy-policy.md](docs/privacy-policy.md) | Política de privacidad |
| [CLAUDE.md](CLAUDE.md) | Contexto permanente para agentes de IA |

## Stack

WXT · TypeScript estricto · React · Vitest · mux.js (TS → MP4).

## Licencia

[MIT](LICENSE).
