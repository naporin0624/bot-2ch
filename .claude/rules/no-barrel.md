---
paths:
  - "apps/**/*.{ts,tsx}"
  - "packages/**/*.{ts,tsx}"
  - "scripts/**/*.{ts,mts}"
---

# No Barrel Imports

Do not use `index.ts` as a barrel file that only re-exports. Consumers must import directly from the source module.

## Forbidden

```typescript
// components/index.ts - barrel file with re-exports only
export { Button } from './button';
export { PostAnchor } from './post-anchor';
export type { ButtonProps } from './button';
```

```typescript
// packages/domain/src/index.ts - same thing for pure functions
export { parseAuthor } from './author';
export { toTrip } from './trip';
```

```typescript
// consumer imports via barrel
import { Button, PostAnchor } from './components';
```

## Required

```typescript
// consumer imports directly
import { Button } from './components/button';
import { PostAnchor } from './components/post-anchor';
```

## When `index.ts` Is Allowed

When `index.ts` contains actual logic or definitions, it is a regular module, not a barrel:

```typescript
// components/button/index.tsx - contains component implementation → OK
export const Button = (props: ButtonProps) => { ... };
```

```typescript
// Writing functions in utils/index.ts instead of utils/<name>.ts → NG
// Split each function into its own named file
```

## Workspace package entry points

パッケージの公開面は `package.json` の `exports` で 1 subpath = 1 module にする。aggregating な `"."` entry（全部を re-export する `index.ts`）は作らない。

```jsonc
// packages/ui/package.json
"exports": {
  "./dialog": "./dist/dialog/index.js",   // ✅ 実装を持つ module を直接指す
  "./preset": "./dist/preset.js"
}
```

```typescript
import { Dialog } from '@bot-2ch/ui/dialog';  // ✅
import { Dialog } from '@bot-2ch/ui';          // ❌ "." の barrel は作らない
```

Hono の app 型（`hono/client` に渡す `typeof app` など）は、`createApp` を定義している module から `export type` する。型のためだけに re-export 用の file を足さない。

## Why

- Better tree-shaking (Worker のバンドルサイズに直接効く)
- Import sources are explicit and easy to trace
- Reduces risk of circular dependencies
- Large barrels negatively impact bundle size
