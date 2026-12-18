---
paths:
  - 'packages/domain/**/*.ts'
---

# packages/domain Rules

## Role

I/O を持たない純粋関数のドメイン層（設計書 §3.3）。トリップ、レス番、author、Markdown のポリシー、cursor、zod の検証をここに置く。mutator と quint の対象をここに閉じ込めるために分けている。**Workers runtime / Node / DOM に依存する実装、I/O、副作用は置かない。**

## Allowed

- TypeScript type definitions (interface, type)
- Zod schemas (validation definitions) と、そこから `z.infer` した型
- Constants
- Utility types
- Pure functions
  - 同じ入力に同じ出力。module-level の可変 state を持たない
  - 1 関数（または密に関わる小さな組）につき 1 ファイル、テストを隣に置く（`trip.ts` + `trip.test.ts`）。mutator はここを測る

```typescript
// ✓ pure function: 入力だけから結果を決める
export const nextPostNumber = (postCount: number): Result<number, ThreadFullError> =>
  postCount >= MAX_POSTS ? err(new ThreadFullError(postCount)) : ok(postCount + 1);

// ✓ zod schema
export const boardSlugSchema = z.string().regex(/^[a-z0-9-]{2,32}$/);
export type BoardSlug = z.infer<typeof boardSlugSchema>;
```

## Prohibited

- Workers の binding と runtime の I/O: D1、R2、Vectorize、AI、Queues、DO、`env`、`fetch`、Cache API
- Node APIs (`node:fs`, `node:path`, `node:crypto` など)
- DOM / `window` / `document`
- module-level の可変 state
- 呼ぶたびに値が変わる入力を中で取ること: `Date.now()` / `new Date()`、`Math.random()`、`crypto.randomUUID()`、ulid の生成。時刻・乱数・id は引数で受け取る

```typescript
// ✗ 時刻を中で取る（テストも mutant の kill もできない）
export const isExpired = (createdAt: number) => Date.now() - createdAt > DAY_MS;

// ✓ 時刻を引数で受ける
export const isExpired = (createdAt: number, now: number) => now - createdAt > DAY_MS;
```

## トリップ

トリップは設計書 §8.3 のとおり `名前#秘密` → `名前◆xxxxxxxxxx`（`base64url(HMAC-SHA256(TRIP_PEPPER, NFC(秘密)))` の先頭 10 文字）。HMAC は WebCrypto で非同期かつ秘密鍵を使うので、`trip.ts` は HMAC を関数で注入して受け取り、純粋に保つ。

## Not here

Hono の `createApp` / DI、`Services` の interface と実装、MCP ツールの定義は `apps/web/src/server` に置く。domain は `apps/web` も `packages/ui` も import しない。
