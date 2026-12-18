---
paths:
  - 'packages/domain/**/*.ts'
  - 'apps/web/src/**/*.ts'
  - 'apps/web/src/**/*.tsx'
  - 'specs/**/*.qnt'
---

# 状態はすべてオートマトンで持つ

このプロジェクトの状態（接続、採番、アップロード、索引、モデレーション、UI の取得状態）は、すべて有限オートマトンとして書く。例外は作らない。

## 3 つの部品

```ts
// 1. 状態: 判別共用体。各 variant はその状態で存在するデータだけを持つ
type State =
  | { readonly kind: 'idle' }
  | { readonly kind: 'connecting'; readonly attempt: number }
  | { readonly kind: 'open'; readonly socket: WebSocket; readonly pull: 'pending' | 'done' }
  | { readonly kind: 'backoff'; readonly attempt: number; readonly delayMs: number };

// 2. 遷移: 純粋で網羅的。(state, event) → state。I/O・時刻・乱数を中で取らない（引数で受け取る）
export const transition = (state: State, event: Event): State => {
  switch (state.kind) {
    case 'idle': /* switch (event.kind) … */
    // …全 variant
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

// 3. 振る舞い: 状態だけから決まる。fx(state) → Effect[]（データとして返す。実行しない）
export const fx = (state: State): readonly Effect[] => {
  switch (state.kind) {
    case 'connecting': return [{ kind: 'connect' }];
    case 'open': return state.pull === 'pending' ? [{ kind: 'pull' }] : [];
    case 'backoff': return [{ kind: 'scheduleRetry', delayMs: state.delayMs }];
    case 'idle': return [];
    default: { const _exhaustive: never = state; return _exhaustive; }
  }
};
```

ドライバ（唯一の不純な部分）は `state = transition(state, event)` の後に `fx(state)` を実行するだけにする。

## 規則

- **遷移は網羅する。** `state.kind` と `event.kind` の両方を `switch` で分け、`never` で網羅を型検査させる。受け付けない組み合わせも「同じ状態を返す」と明示的に書く（暗黙の default に頼らない）。
- **振る舞いは `fx(state)` だけが決める。** 遷移の戻り値に effect を混ぜない。「一度だけ実行する」必要がある effect は、状態に持たせる（例: `pull: 'pending' | 'done'`。effect の完了を event で受けて `done` に遷移する）。フラグやカウンタを状態の外に置かない。
- **状態の外から状態を読まない。** コールバックで `if (state.kind !== 'open') return` と書いたら、遷移が 1 本足りないということ。遷移関数に移す。
- **effect が値を生むとき**（ソケットを開く、D1 の結果が返る）は、ドライバが結果を event として dispatch し、遷移関数がその意味を決める。
- **ハイバネートする DO** はフィールドに状態を持てない。`ctx.getWebSockets()` と `ctx.storage` から状態を組み立て直し、同じ `transition` / `fx` に通す。
- **クラスの boolean / nullable で状態を表さない**（`disposed: boolean`、`socket?: WebSocket` は禁止。variant にする）。

## テスト（TDD + mutation）

1. `transition` は表で書く: `(state, event) → state` を全 variant × 全 event で並べる。mock は使わない。
2. `fx` は表で書く: `state → Effect[]`。
3. ドライバのテストは、effect を実行する順序だけを 1 本書く。
4. `pnpm mutate` で生き残った mutant がなくなるまでテストを足す（`mutation-test-loop` skill）。遷移表に抜けがあると mutant が生き残るので、網羅の確認にもなる。

## quint との対応

同じオートマトンを `specs/*.qnt` に書く。quint の `action` は `transition` の各 case に、`var` は State の variant に 1 対 1 で対応させる。spec は実装より先に書き、invariant を quint で検査してから TypeScript の表テストに落とす（`checking-lifecycles-with-quint` skill）。

関連: `modeling-state-transitions` skill（詳細な例）、`checking-lifecycles-with-quint` skill、`mutation-test-loop` skill。
