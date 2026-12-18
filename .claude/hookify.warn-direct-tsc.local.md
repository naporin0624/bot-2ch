---
name: warn-direct-tsc
enabled: true
event: bash
action: ask
pattern: (npx|pnpm)\s+(exec\s+)?tsc(?!\s*go)|(^|[;&|]\s*)tsc\b
---

**Use `pnpm typecheck` instead of direct tsc**

Project uses `@typescript/native-preview` (tsgo) for type checking.

**Correct command:**

```bash
pnpm typecheck
```

**Why:**

- `pnpm typecheck` runs tsgo on the root project and every workspace package (`pnpm -r --if-present typecheck`)
- Direct `tsc` may use different configuration
- Consistent tooling across the team
