---
paths:
  - "apps/**/*.{ts,tsx}"
  - "packages/**/*.{ts,tsx}"
---

# TypeScript Type Safety Rules

## Type Modeling

`satisfies` over `as`、`unknown` over `any`、optional field と union の使い分けは `precise-type-modeling` skill に従う。外から来る値（MCP の引数、JSON body、D1 の行）は zod で parse してから型を付ける。

## Interface vs Type Philosophy

### Use `interface` for Behaviors and Contracts

Interfaces define **what something can do** - service contracts, function signatures:

```typescript
// Service contracts (設計書 §3.2 の Services の中身)
interface ThreadService {
  create(input: CreateThreadInput): ResultAsync<Thread, ThreadError>;
  readPosts(threadID: ThreadId, afterNo: number, limit: number): ResultAsync<readonly Post[], ThreadError>;
}

interface RealtimeService {
  notify(signal: PostedSignal): ResultAsync<void, RealtimeError>;
}

// Function signatures
interface Comparator<T> {
  (a: T, b: T): number;
}
```

### Use `type` for Data Structures

Types define **what something is** - data shapes, unions, computed types:

```typescript
// Data structures
type Post = {
  readonly threadID: ThreadId;
  readonly no: number;
  readonly author: Author;
  readonly body: string;
  readonly createdAt: string; // RFC3339 format
};

// Union types
type ThreadSort = "bump" | "new";
type SearchMode = "keyword" | "semantic" | "hybrid";

// Computed types
type PostKeys = keyof Post;
type ReadonlyPost = Readonly<Post>;
```

## Results, not Result-shaped unions

失敗しうる処理は neverthrow の `Result` / `ResultAsync` で返す。`{ success: true; value } | { success: false; error }` のような自前の union を作らない。合成は `chaining-neverthrow-results`、エラー型は `modeling-errors-as-classes`、tag 付き union の分岐は `branching-modeled-state-with-switch` skill。

## Strict Null Checks

Always handle null/undefined explicitly:

```typescript
// Use optional chaining
const trip = post.author.trip?.value;

// Use nullish coalescing
const displayName = author.name ?? "名無しさん";

// Explicit null checks
if (row !== null && row !== undefined) {
  processRow(row);
}
```

## Imports and Aliases

### Workspace packages by package name

`tsconfig*.json` に `paths` は無い。足さない。workspace package は `package.json` の `exports` を通して名前で import する。

```typescript
// Correct
import { Dialog } from "@bot-2ch/ui/dialog";

// Incorrect - reaching into another package by relative path
import { Dialog } from "../../../packages/ui/src/dialog";
```

package の中では相対 import を使う。

### Package `imports` (`#styled/css`)

`packages/ui` の `#styled/css` は `package.json` の `imports`（subpath imports）で、Panda の生成物 `styled-system/css` 1 か所だけを指す。これは下の「project root alias」ではない。

```typescript
import { css, cva } from "#styled/css";
```

### Forbidden Aliases

- **Project root alias** (`#/*` → `./src/*`, `@/*` → `./src/*` etc.) is forbidden. Do not alias the entire project root. 必要なら特定の 1 か所を指す subpath import にするか、相対 path を使う。
