# ADR-0004 — Cola de 3 descargas, rangos paralelos en directos y pausa que conserva lo bajado

- **Estado:** aceptada (retroactiva)
- **Fecha:** 2026-12-17

## Contexto
Muchas descargas a la vez saturan memoria, red y los servidores (algunos transcodifican al vuelo y responden 503). Se
quiere ir más rápido en servidores que limitan por conexión, y poder pausar sin perder lo avanzado.

## Decisión
- **Máximo 3 descargas activas** (`MAX_CONCURRENT_DOWNLOADS`), cola FIFO. Una descarga **pausada no ocupa cupo**; al reanudar vuelve
  a la cola si no hay hueco. La lógica es pura (`queue.ts`).
- **HLS:** 5 segmentos en paralelo por descarga (`HLS_SEGMENT_CONCURRENCY`), 3 reintentos con backoff exponencial.
- **Directos:** sondeo `Range: bytes=0-0`; con 206 + `Content-Range` coherente y ≥ 1 MB → trozos de 2 MB y **3 hilos**
  (`DIRECT_PARALLEL_THREADS`). Si no, una sola conexión con `chrome.downloads` (pausable con su API nativa).
- **Pausa:** deja de tomar trabajo nuevo; lo en vuelo termina; lo ya bajado se conserva en memoria y no se repite.

## Alternativas consideradas
- **Sin límite o límite mayor:** más rápido en el mejor caso, pero 15+ conexiones por descarga hacen que algunos servidores respondan 503.
- **Concurrencia por host:** mejor para servidores que transcodifican; queda como T-022.
- **Guardar trozos en disco para pausas largas:** ver T-023.

## Consecuencias
- Positivas: uso de recursos acotado y predecible; descargas más rápidas cuando el servidor limita por conexión.
- Negativas / riesgos: hasta 15 conexiones simultáneas (3×5) en HLS; una pausa larga puede caducar el token de sesión de la URL.
- Revertir: cambiar las constantes; la cola está aislada en `queue.ts`.

## Adenda (2026-12-17) — Resiliencia tras la revisión T-007

Un caso real (un directo de 382 MB que falló con HTTP 403 en el trozo 73, probablemente por caducidad del token de la URL) y la revisión independiente
llevaron a ampliar esta decisión:

- Ante 401/403/429/503 en un trozo se **bajan los hilos 3→2→1** y se reintenta con backoff largo (1, 2, 4, 8, 15 s). Los hilos no se restauran dentro de la misma ejecución.
- Los trozos ya descargados se **conservan 10 min** tras un error reintentable y **Reintentar** solo pide los que faltan (con URL fresca de la misma pestaña si existe y el tamaño coincide).
- Timeout por petición (90 s) y watchdog (180 s sin señal de vida) para que una descarga colgada nunca ocupe un cupo; los motores emiten latidos.
- El offscreen responde `unknown`/`assembling` y el background trata el motor perdido como error.
- Alternativa descartada: persistir los trozos en disco para sobrevivir a un reinicio (T-023); sigue en el backlog.
- Riesgo asumido: HLS aún no es reintentable; los trozos retenidos ocupan memoria hasta 10 min.

Detalle: [architecture.md](../architecture.md#resiliencia-y-ciclo-de-vida-del-motor).
