---
description: Muestra el estado del board y de las tareas (solo lectura)
argument-hint: [filtro opcional, p. ej. "blocked" o "T-104"]
allowed-tools: Read, Grep, Glob
---

Lee `docs/tasks/BOARD.md` y el campo **Estado** de cada `docs/tasks/T-*.md`. No modifiques nada.

Filtro: $ARGUMENTS

Responde con:
1. Una tabla: ID · tarea · estado · veredicto del revisor (si existe).
2. Incoherencias entre el board y los archivos de tarea (estado distinto, tareas sin archivo, archivos sin fila).
3. La siguiente tarea recomendada (la primera `todo` cuyas dependencias estén `done`).
