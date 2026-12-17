# Arnés de desarrollo con agentes

Cómo se desarrolla este repo con Claude Code usando 3 roles: **arquitecto-orquestador**, **implementador** y **revisor**.

## 1. Por qué el arquitecto corre en la sesión principal

En Claude Code, un subagente **no puede lanzar otros subagentes**. Por eso el arquitecto, que además orquesta, se ejecuta en la **sesión principal** con el comando `/orchestrate`, que carga su rol desde `.claude/agents/architect.md`. El implementador y el revisor son **subagentes** que el arquitecto invoca.

```mermaid
flowchart TD
  H[Persona] -->|/orchestrate &lt;feature o T-XXX&gt;| A[Arquitecto-orquestador<br/>sesión principal]
  A -->|1. diseña| D[docs/architecture.md<br/>docs/adr/*]
  A -->|2. planifica| T[docs/tasks/T-*.md<br/>BOARD.md]
  A -->|3. delega 1 tarea| I[Implementador<br/>subagente]
  I -->|código + tests + informe| A
  A -->|4. pide revisión| R[Revisor<br/>subagente]
  R -->|APPROVED / CHANGES_REQUESTED| A
  A -->|si hay cambios, máx. 3 vueltas| I
  A -->|5. integra y cierra| T
  A -->|decisiones de producto o bloqueos| H
```

## 2. Roles

| | Arquitecto-orquestador | Implementador | Revisor |
|---|---|---|---|
| Dónde corre | Sesión principal (`/orchestrate`) | Subagente `implementer` | Subagente `reviewer` |
| Escribe código de producto | No (salvo arreglos triviales de integración) | Sí, solo los archivos de su tarea | No |
| Escribe docs | `docs/**`, `CLAUDE.md` | Solo el "Informe del implementador" de su tarea | Solo la sección "Revisión" de la tarea |
| Ejecuta | Verificación completa | Tests y tipos | Verificación completa, comprobaciones de arquitectura, `git diff` |
| Decide | Diseño, orden, alcance, cuándo escalar | Detalles internos dentro del contrato | Veredicto |
| Modelo | Opus (`model: opus`; en la sesión principal, el que elijas al abrir Claude Code) | Sonnet (`model: sonnet`) | Opus (`model: opus`) |

Los comandos concretos (tests, tipos, verificación completa) están en la sección **Comandos** de `CLAUDE.md`.

## 3. Ciclo de una feature

1. **Entrada.** La persona ejecuta `/orchestrate <descripción>` o `/orchestrate T-XXX`.
2. **Análisis.** El arquitecto lee `CLAUDE.md`, `docs/architecture.md`, los ADRs y `BOARD.md`. Si hay ambigüedad de producto, **pregunta antes de planificar**.
3. **Diseño.** Si la feature cambia un puerto, un contrato, el modelo o añade una dependencia, escribe un ADR y actualiza `architecture.md`.
4. **Plan.** Divide la feature en tareas pequeñas (1 a 5 archivos) con `docs/tasks/TEMPLATE.md`, en orden de dependencia. Las registra en `BOARD.md` como `todo`.
5. **Implementación.** Para cada tarea: la marca `in_progress`, invoca al `implementer` con la ruta de la tarea y lee su informe.
6. **Revisión.** La marca `review` e invoca al `reviewer`.
   - `APPROVED` → `done`.
   - `CHANGES_REQUESTED` → vuelve a 5 con las observaciones. **Máximo 3 vueltas**; después `blocked` y escala a la persona.
7. **Cierre.** Verificación completa sobre el conjunto, docs actualizados y resumen de 5 líneas como máximo con un mensaje de commit sugerido.

Las tareas sin dependencias entre sí y sin archivos en común pueden delegarse en paralelo. Nunca dos tareas que toquen el mismo archivo.

## 4. Protocolo de mensajes

**Arquitecto → Implementador**
```
Implementa la tarea docs/tasks/T-007-....md.
Restricciones: solo los archivos listados en "Archivos permitidos".
Al terminar, completa la sección "Informe del implementador" de la tarea.
```

**Implementador → Arquitecto** (sección de la tarea)
```
Estado: listo | bloqueado
Archivos modificados: …
Tests añadidos: …
Comandos ejecutados y resultado: …
Decisiones tomadas: …
Dudas / riesgos: …
```

**Arquitecto → Revisor**
```
Revisa la tarea docs/tasks/T-007-....md contra sus criterios,
CLAUDE.md y docs/architecture.md. Escribe tu veredicto en la sección "Revisión".
```

**Revisor → Arquitecto** (sección de la tarea)
```
Veredicto: APPROVED | CHANGES_REQUESTED
Bloqueantes: [archivo:línea] problema → cambio esperado
No bloqueantes: …
Verificación: … ✔
```

## 5. Reglas de escalamiento a la persona

El arquitecto se detiene y pregunta cuando:
- hay una decisión de producto (campos, textos, flujo, proveedor);
- se necesita un secreto, una cuenta o un recurso externo;
- un cambio es irreversible o afecta datos reales (migraciones, borrar o crear datos en sistemas externos);
- una tarea queda `blocked` tras 3 vueltas de revisión.

## 6. Comandos del día a día

| Qué | Cómo |
|---|---|
| Feature completa o tarea del backlog | `/orchestrate <descripción>` · `/orchestrate T-104` |
| Ver el estado | `/board` · `/board blocked` · `!cat docs/tasks/BOARD.md` |
| Usar un solo rol | "usa el agente reviewer para revisar T-104" |
| Ver agentes disponibles | `/agents` |
| Ver la lista de pasos en curso | Ctrl+T |

---

## 7. Variante liviana (la que se usa en este proyecto)

El ciclo completo de arriba (tarea por archivo + revisor en cada tarea) es el ideal. Este proyecto arrancó
con una **variante liviana**, que sigue vigente para cambios pequeños y medianos:

| Pieza | Variante liviana | Ciclo completo |
|---|---|---|
| Arquitecto | Sesión principal. Decide el diseño y escribe el *brief* | Igual, vía `/orchestrate` |
| Brief al implementador | Mensaje con alcance, restricciones y verificación obligatoria | Archivo `docs/tasks/T-XXX-*.md` |
| Implementador | `implementer` con `model: sonnet`, una iteración por brief | Igual, uno por tarea |
| Revisor | **A demanda**, sobre bloques grandes o antes de publicar (`reviewer`, Opus, solo lectura) | En cada tarea |
| Verificación | El arquitecto **repite** `npm run check && npm run build` por su cuenta; el informe del implementador no es prueba | Igual + revisor |
| Prueba de comportamiento | La persona en Chrome real (no hay e2e automático) | Igual, ver [testing.md](testing.md) |
| Registro | Una fila en la tabla "Hecho" de [BOARD.md](tasks/BOARD.md) | Fila + archivo de tarea |

**Cuándo pasar al ciclo completo** (tarea con archivo y revisor): cambios en los contratos de mensajes
(`src/lib/types.ts`), en los permisos del manifest, en la cola/estado de descargas, o cualquier cosa que
vaya a publicarse en la Chrome Web Store. Para esos, además, ADR en `docs/adr/`.

**Reglas que se mantienen siempre**
- El código de producto lo escribe el `implementer` (Sonnet); el arquitecto solo hace arreglos triviales de integración.
- El implementador no puede probar en Chrome real: debe decir qué queda sin verificar y qué probar a mano.
- Nada se da por hecho sin la verificación en verde repetida por el arquitecto.
- Sin commit ni push salvo que la persona lo pida.
