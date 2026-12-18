---
paths:
  - "apps/**/*"
  - "packages/**/*"
---

# File and Directory Naming Conventions

生成物（`styled-system/`、`routeTree.gen.ts`、`worker-configuration.d.ts`）はこのルールの対象外。

## Kebab-Case Everywhere

All files and directories use kebab-case:

```
components/
├── post-anchor/         # NOT PostAnchor/ or postAnchor/
├── new-posts-badge/
└── board-list/

hooks/
├── use-thread-stream.ts # NOT useThreadStream.ts
└── use-follow-scroll.ts

packages/domain/src/
├── post-number.ts       # NOT postNumber.ts
├── markdown-policy.ts
└── trip.ts
```

### Exception: TanStack Start route files

`apps/web/src/routes/` のファイル名は router のファイルベースルーティングが決める。`__root.tsx`、`$board/index.tsx`、`$board/$threadId.tsx` はそのまま使う（kebab-case にしない）。route の中に置く component 用ディレクトリは `-` で始めて router に無視させる（`-components/`）。詳しくは `tanstack-router.md`。

## Namespace Convention

When a directory provides namespace context, child files should NOT repeat that namespace:

```
# Correct
server/services/thread/
├── index.ts             # NOT thread-service.ts
├── repository.ts        # NOT thread-repository.ts
└── index.test.ts        # NOT thread.test.ts

components/
├── button/
│   ├── index.tsx        # NOT button-component.tsx
│   └── styles.css.ts

hooks/
├── use-thread-stream.ts # "use-" prefix is standard for hooks

# Incorrect
components/
├── button/
│   ├── button-component.tsx  # Redundant - already in button/
│   └── button-styles.css.ts  # Redundant
```

## Component Directory Structure

Each component lives in its own directory:

```
<component-name>/
├── index.tsx                           # Component implementation & exports
├── styles.css.ts                       # Panda CSS styles (NOT <name>.styles.ts)
└── <component-name>.browser.test.tsx   # Tests (packages/ui は browser mode)
```

### Example

```
packages/ui/src/dialog/
├── index.tsx
├── styles.css.ts
└── dialog.browser.test.tsx
```

## Style Naming Convention

Use `xxxRoot` pattern for root/wrapper elements. Never use `container`, `wrapper`, or similar generic names:

```ts
// ✅ Correct - xxxRoot pattern
export const root = css({ ... })        // Component's root element
export const headerRoot = css({ ... })  // Post header section
export const listRoot = css({ ... })    // List wrapper

// ❌ Wrong - generic names
export const container = css({ ... })
export const wrapper = css({ ... })
export const listWrapper = css({ ... })
```

### Style Import Pattern

Always import styles as namespace:

```tsx
// ✅ Correct - namespace import
import * as styles from './styles.css';

<div className={styles.root}>
  <h1 className={styles.heading}>Title</h1>
</div>
```

```tsx
// ❌ Wrong - named exports
import { root, heading } from './styles.css';
```

## Test File Naming

- Unit tests: `<module-name>.test.ts` / `index.test.ts`（directory が名前空間のとき）
- Browser tests: `<component-name>.browser.test.tsx`（`packages/ui/vitest.browser.config.ts` の include）
- Integration tests: `<feature-name>.integration.test.ts`

Always colocate tests with the code they test. `index.ts` は中身（実装）を持つ module の入口としてだけ使い、re-export だけの barrel にはしない（`no-barrel.md`）。
