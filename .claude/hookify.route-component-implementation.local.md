---
name: route-component-implementation
enabled: false
event: file
action: ask
conditions:
  - field: file_path
    operator: regex_match
    pattern: packages/ui/src/.*\.(tsx|css\.ts)$
---

Use the `component-implementation` agent for design-system components in `packages/ui`.

These files follow the react-aria-components + Panda CSS conventions (tokens first, `root`/`xxxRoot` naming, `exports` subpath per component).
Launch the `component-implementation` specialist via the **Task tool**.
