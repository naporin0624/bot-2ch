---
description: Require TDD (Red-Green-Refactor) for domain, server and design-system code
paths:
  - "packages/domain/**/*.ts"
  - "apps/web/src/server/**/*.ts"
  - "packages/ui/src/**/*.{ts,tsx}"
---

Code under `packages/domain/`, `apps/web/src/server/`, and `packages/ui/src/` must be developed with TDD.

Invoke the `superpowers:test-driven-development` skill and follow the Red → Green → Refactor cycle.

- Place test files next to the implementation: `*.test.ts` / `*.test.tsx`（`packages/ui` の component は `*.browser.test.tsx`。`testing.md`）
- Use vitest as the test runner. Run a single file in its package: `pnpm --filter ./packages/domain exec vitest run src/trip.test.ts`（`apps/web` なら `--filter ./apps/web`）
- Follow the progression: fake it → triangulate → obvious implementation
- 差分の mutant は pre-push で全部 kill する前提で書く（`mutator.md`）。分岐・境界値ごとに assertion を置く
- レス番の採番やリアルタイムの追いつき（設計書 §10 の性質）に触れるときは、実装より先に `specs/*.qnt`（`thread-numbering.qnt` / `realtime-catchup.qnt`）に quint の性質を書き、`pnpm spec:typecheck` を通してからテストに落とす
