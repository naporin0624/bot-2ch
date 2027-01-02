---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.spec.ts"
---

# Testing Conventions

テストは層ごとに走る場所が違う（設計書 §10）。root の `vitest.config.ts` は `packages/*/vitest.config.ts` と `apps/*/vitest.config.ts` を project として束ねるので、`pnpm test` で全部の node / jsdom テストが走る。

| 層 | 対象 | 走る場所 | タイミング |
| --- | --- | --- | --- |
| 1 | `packages/domain`、`apps/web/src/server/services`、Hono routes / MCP tools | vitest（node） | push gate（変更に関係するテスト） |
| 2 | D1 リポジトリ、Durable Objects | vitest + `@cloudflare/vitest-plugin` | push gate（server・db・realtime・domain が変わったとき） |
| 3 | `packages/ui` / `apps/web` の component | vitest browser mode（Playwright） | push gate（ui・features・routes が変わったとき） |

GitHub Actions は fork からの PR と手動実行（workflow_dispatch）でだけ動く。例外は Security で、main への push でも動く。

Tests are colocated with the code they test（`naming.md`）。

## 1. Domain / services / routes（node）

### Assert Results without branching

neverthrow の `Result` は `if (result.isOk())` で分岐せず、値ごと比べる。`isOk()` / `isErr()` を使うのは assertion の中だけ（`chaining-neverthrow-results` skill）。

```typescript
import { describe, it, expect } from "vitest";
import { err, ok } from "neverthrow";
import { parseAuthor } from "./author";

describe("parseAuthor", () => {
  it("splits name#secret into name and secret", () => {
    expect(parseAuthor("名無し#sentinel-secret")).toEqual(ok({ name: "名無し", secret: "sentinel-secret" }));
  });

  it("rejects an empty name", () => {
    expect(parseAuthor("#secret")).toEqual(err(new EmptyAuthorNameError()));
  });
});

// ❌ branching hides a failing path
const result = parseAuthor("名無し#sentinel-secret");
if (result.isOk()) {
  expect(result.value.name).toBe("名無し");
}
```

`ResultAsync` は `await` してから同じように比べる: `expect(await service.post(input)).toEqual(ok({ no: 2 }))`。

### Routes and MCP tools with fake services

route は `createApp(makeServices)` に fake の `Services` を渡して `app.request()` で叩く。D1 も Miniflare も要らない。`c.executionCtx` は ctx を渡さないと throw するので、fake の `ExecutionContext` も渡す。

```typescript
const services = fakeServices({
  thread: { readPosts: vi.fn<ThreadService["readPosts"]>(() => okAsync([firstPost])) },
});
const app = createApp(() => services);

it("returns posts after the cursor", async () => {
  const res = await app.request("/api/threads/t1/posts?after=0", {}, fakeEnv, fakeExecutionContext);

  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ posts: [firstPost], nextAfterNo: 1 });
});
```

MCP ツールも同じ `services` を呼ぶので、同じ fake で入力検証（zod）とエラーの写像を確かめる。

`vi.fn` は `vi.fn<(arg: Type) => ReturnType>()` の形で型を付ける。

## 2. D1 repositories / Durable Objects（Workers runtime）

D1 と DO は `@cloudflare/vitest-plugin` で、本物の workerd の中で測る。in-memory SQLite（better-sqlite3）で代用しない。D1 の SQL 方言、`batch`、DO の hibernation は workerd でしか再現しない。

- D1 の binding はテストごとに空の DB として渡される。各テスト（または `beforeEach`）で migrations（`drizzle-migration.md`）を当ててから repository を組み立てる
- repository は D1 binding（drizzle の client）を引数で受ける形にし、テストから注入する
- `RoomDO` はテストから stub を取り、WebSocket の accept と broadcast を確かめる
- 設定は `apps/web/vitest.workers.config.ts`、テストは `apps/web/test/workers/**/*.workers.test.ts`。API 名は plugin の README を読んでから書く

## 3. packages/ui（Vitest browser mode）

`packages/ui` の component は Vitest browser mode + Playwright（chromium）で測る。`*.test.tsx` は `vitest.config.ts`（jsdom）、`*.browser.test.tsx` は `vitest.browser.config.ts`。

### Configuration

`packages/ui/vitest.browser.config.ts`:

```typescript
export default defineConfig({
  plugins: [react()],
  // Deps to bundle up front. Add one here when a run logs "new dependencies optimized".
  optimizeDeps: { include: ["react-aria-components", "vitest-browser-react"] },
  test: {
    globals: true,
    include: ["src/**/*.browser.{test,spec}.{ts,tsx}"],
    browser: {
      enabled: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      headless: true,
      viewport: { width: 1280, height: 800 },
    },
  },
});
```

### Test Pattern

```tsx
// button.browser.test.tsx
import { describe, it, expect, vi } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";
import { Button } from "./index";

describe("Button", () => {
  it("should render children", async () => {
    render(<Button>Click me</Button>);
    await expect.element(page.getByRole("button", { name: "Click me" })).toBeVisible();
  });

  it("should match the dark theme screenshot", async () => {
    document.documentElement.setAttribute("data-theme", "dark");
    render(<Button>Post</Button>);

    await expect(document.body).toMatchScreenshot("button-dark");
  });
});
```

Fakes are passed via props or context; browser tests never hit the network.

### Commands

`styled-system/` は生成物。`test:browser` は codegen しないので、新しい worktree では先に一度 `panda:codegen` を回す。

```bash
pnpm --filter @bot-2ch/ui panda:codegen

# Run browser tests
pnpm --filter @bot-2ch/ui test:browser

# Run specific test file
pnpm --filter @bot-2ch/ui exec vitest run --config vitest.browser.config.ts src/dialog/dialog.browser.test.tsx

# Update screenshot references
pnpm --filter @bot-2ch/ui exec vitest run --config vitest.browser.config.ts --update
```

### Screenshot Storage

Screenshots are stored alongside tests:

```
packages/ui/src/dialog/
├── dialog.browser.test.tsx
└── __screenshots__/
    └── dialog.browser.test.tsx/
        └── <name>-chromium-darwin.png
```

Review the screenshots visually, and update references with `--update` only when the layout changes intentionally.

### Query Priority

Use queries in this order (most to least preferred):

1. `page.getByRole()` - Accessible to everyone
2. `page.getByLabelText()` - Form elements
3. `page.getByPlaceholderText()` - When no label
4. `page.getByText()` - Non-interactive elements
5. `page.getByTestId()` - Last resort

### Interaction Testing

```typescript
it("should call onPress when clicked", async () => {
  const handlePress = vi.fn<() => void>();
  render(<Button onPress={handlePress}>Click</Button>);

  await page.getByRole("button", { name: "Click" }).click();

  expect(handlePress).toHaveBeenCalledOnce();
});
```
