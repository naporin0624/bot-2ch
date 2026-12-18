---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Idempotent Cleanup via Readonly Array

クロージャやファクトリ内で「取得 → あとで cleanup」する resource は、単一スロットの `let` や `{ value: T }` ラッパーではなく、**`let xs: readonly T[] = []` を再代入して** 管理する。配列はその場で書き換えない（`push` / `splice` / `length = 0` を使わない）。

cleanup を構造的に冪等化し、件数 0/1/N で同じコードにできる。

## When to Use

以下の pattern を見かけたら本ルールが発火する:

- **Listener の remover を集める**: realtime client が WebSocket / `window` に付けた `addEventListener` を外す関数を、後でまとめて呼ぶ
- **Unsubscriber 群を集める**: `subscribe()` が返す off 関数を後でまとめて呼ぶ
- **AbortController 群**: in-flight の差分 pull（`GET /api/threads/:id/posts?after=…`）を、切断・unmount 時に一括 abort
- **Disposable 集合**: `dispose()` を持つ resource を複数集めて一斉解放
- **React `useEffect` の cleanup**: effect の中で取得した複数の resource を、返す cleanup 関数でまとめて閉じる

ファクトリやクロージャ内に `let unsubscribe: ... | undefined` / `{ value: T | null }` が現れたら、本ルールに従い readonly 配列の再代入に書き換える。

「取得して後で release」の構造を持たない値 (timer ID 単発、オートマトンの現在の state) は対象外 — そちらは `let` で OK。接続状態や再接続の試行回数のような「状態」は、フラグや counter ではなく [state-machines.md](./state-machines.md) のオートマトンに持たせる。

## Principle

> 配列は書き換えず、新しい配列を代入する。

acquire と release が pair になる resource (listener remover, unsubscriber, disposable, abort controller など) は、

1. `let xs: readonly T[] = []` で領域を作り
2. acquire 時は `xs = [...xs, resource]`
3. 個別に外すときは `xs = xs.filter((x) => x !== resource)`
4. 全部 release するときは、先に空にしてから閉じる: `const closing = xs; xs = []; for (const x of closing) x();`

これだけで cleanup が冪等になり、null check / undefined check / `removed` フラグが不要になる。

4 で「先に空にする」のは、release の途中で同じ cleanup が再入しても、2 回閉じないため（例: `close()` が同期的に `close` イベントを発火し、その handler がまた cleanup を呼ぶ）。

## Pattern

```typescript
// ✅ Correct — readonly array, reassigned; empty first, then release
const listen = <K extends keyof WebSocketEventMap>(
  ws: WebSocket,
  type: K,
  handler: (event: WebSocketEventMap[K]) => void,
): (() => void) => {
  ws.addEventListener(type, handler);
  return () => ws.removeEventListener(type, handler);
};

export const createThreadConnection = (url: string, onSignal: (signal: Signal) => void) => {
  let removers: readonly (() => void)[] = [];

  const connect = (): void => {
    const ws = new WebSocket(url);
    removers = [
      ...removers,
      listen(ws, 'message', (event) => onSignal(decodeSignal(event.data))),
      listen(ws, 'close', () => scheduleReconnect()),
      () => ws.close(),
    ];
  };

  const dispose = (): void => {
    const closing = removers;
    removers = [];
    for (const remove of closing) remove();
  };

  return { connect, dispose };
};
```

```typescript
// ❌ Forbidden — mutating the array in place (push is also an oxlint error)
const removers: (() => void)[] = [];
removers.push(listen(ws, 'message', handler));
for (const remove of removers) remove();
removers.length = 0;
```

```typescript
// ❌ Forbidden — let による単一スロット再代入
let removeMessage: (() => void) | undefined;

const connect = () => {
  removeMessage = listen(ws, 'message', handler);
};
const dispose = () => {
  if (removeMessage !== undefined) {
    removeMessage();
    removeMessage = undefined; // null clear が必要
  }
};
```

```typescript
// ❌ Forbidden — { value: T } ラッパー
const wsRef: { value: WebSocket | null } = { value: null };
const removed: { value: boolean } = { value: false }; // 二重呼び出しガードまで生えがち
```

## Why

| 観点                  | readonly 配列の再代入     | 配列のその場書き換え         | 単一スロットの let         | `{ value: T }` ラッパー    |
| --------------------- | ------------------------- | ---------------------------- | -------------------------- | -------------------------- |
| 冪等性                | 空配列の代入で確保        | `length = 0` で確保          | undefined チェックが要る   | null チェックが要る        |
| 0/1/N で同じコード    | ○                         | ○                            | × (件数別に分岐)           | × (件数別に分岐)           |
| release 中の再入      | 先に空にするので安全      | 閉じている配列が書き換わる   | 個別対応                   | 個別対応                   |
| 変化の見え方          | 代入した 1 か所だけ       | 同じ配列を持つ全員に見える   | 代入した 1 か所だけ        | 同じオブジェクトを持つ全員 |
| 意図の読みやすさ      | 「集めて全部閉じる」      | 「集めて全部閉じる」         | 「単一 slot を上書き」     | 「const を強制した hack」  |

その場での書き換え（`push` / `splice` / `length = 0`）は、同じ配列を参照している他の場所からも変化が見える。再代入なら、変化は代入した 1 か所でしか起きない。

## Variant: AbortController 群（in-flight の差分 pull）

合図を受けて走らせた pull が、切断や unmount の時点でまだ終わっていなければ一括 abort する:

```typescript
// ✅ Correct — add by spread, remove by filter, abort after emptying
export const createCatchUpFetcher = (fetchPostsAfter: FetchPostsAfter) => {
  let controllers: readonly AbortController[] = [];

  const pull = async (threadID: string, afterNo: number): Promise<readonly Post[]> => {
    const controller = new AbortController();
    controllers = [...controllers, controller];
    try {
      return await fetchPostsAfter(threadID, afterNo, controller.signal);
    } finally {
      controllers = controllers.filter((c) => c !== controller);
    }
  };

  const cancelAll = (): void => {
    const aborting = controllers;
    controllers = [];
    for (const controller of aborting) controller.abort();
  };

  return { pull, cancelAll };
};
```

進行中の controller を個別に外す場合は `filter`、全部閉じる場合は空配列の代入。どちらも冪等。

## Variant: React `useEffect` cleanup

effect の中で複数の resource を取るときも同じ形にする。cleanup は StrictMode で 2 回走りうるので、冪等であることが効く。

```tsx
// USEEFFECT_JUSTIFICATION: wires the realtime client (external system) to the query cache
useEffect(() => {
  let offs: readonly (() => void)[] = [];
  offs = [...offs, realtime.subscribe(handleSignal)];
  offs = [...offs, listenWindow('online', realtime.reconnect)];
  return () => {
    const closing = offs;
    offs = [];
    for (const off of closing) off();
  };
}, [realtime, handleSignal]);
```

## When Single-Slot `let` is Acceptable

真の **single-slot mutation** (集める性質がない値) は、単一の値の `let` を使う。`{ current: T }` / `{ value: T }` のラッパーにはしない。
詳細は [functional-programming.md の "Mutable State: `let`, Not a Wrapper Object"](./functional-programming.md) 参照。

| 用途                    | 推奨                                               |
| ----------------------- | -------------------------------------------------- |
| Listener remover 群     | `let xs: readonly (() => void)[] = []` + 再代入    |
| Unsubscribe 関数群      | `let xs: readonly (() => void)[] = []` + 再代入    |
| Disposable 集合         | `let xs: readonly Disposable[] = []` + 再代入      |
| AbortController         | `let xs: readonly AbortController[] = []` + 再代入 |
| Timer ID (単発)         | `let timerID: ... \| undefined`                    |
| 現在の state（driver）  | `let state: State`（`state = transition(state, event)`） |

## Decision

```
取得した resource を後で release するか?
├── Yes
│   └── let xs: readonly T[] + 再代入（追加は spread、個別に外すのは filter、全部は空にしてから閉じる）
└── No
    └── 単一値の純粋な mutation? (timer / driver の現在 state)
        ├── Yes → let
        └── No  → const + 関数合成 / 早期 return
```

## References

- [functional-programming.md](./functional-programming.md) — `let` を使ってよい場所の文脈
- [design-principles.md](./design-principles.md) — Factory DI / CQS (command が cleanup 関数を返す pattern)
- [headless-app-pattern.md](./headless-app-pattern.md) — realtime client での適用例
