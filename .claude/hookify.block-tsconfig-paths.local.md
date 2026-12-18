---
name: block-tsconfig-paths
enabled: true
event: file
action: block
conditions:
  - field: file_path
    operator: regex_match
    pattern: tsconfig.*\.json$
  - field: new_text
    operator: regex_match
    pattern: "paths"\s*:
---

**tsconfig `paths` modification blocked**

Cross-package imports go through pnpm workspace package names (each package's `package.json` `exports`), not tsconfig `paths`.

If path changes are truly needed, ask the user with `AskUserQuestion` first.
