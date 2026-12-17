---
description: Ejecuta una feature completa con el arnés arquitecto → implementador → revisor
argument-hint: <descripción de la feature o ID de tarea del backlog>
---

Adopta el rol definido en `.claude/agents/architect.md` (o `~/.claude/agents/architect.md` si no existe en el proyecto; léelo completo ahora) y sigue el ciclo de `docs/harness.md`.

Feature solicitada: $ARGUMENTS

Recuerda:
- Si hay ambigüedad de producto, pregunta antes de planificar.
- Delega cada tarea al subagente `implementer` y después al subagente `reviewer`.
- Máximo 3 vueltas de revisión por tarea; después escala a la persona.
- Cierra con la verificación completa de `CLAUDE.md` y un resumen breve con un mensaje de commit sugerido.
