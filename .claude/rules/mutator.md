---
paths:
  - 'mutator.config.json'
  - 'mutator.accepted.json'
  - 'packages/domain/**/*.ts'
  - 'apps/web/src/server/services/**/*.ts'
---

# Mutator（push 時の mutation testing）

`packages/domain` と `apps/web/src/server/services` をはじめ、`mutator.config.json` の `include` にある source の変更は、push の前に mutator（`@mizchi/mutator`）で確かめる（設計書 §10）。`origin/main` との差分にある mutant が 1 つでもテストで捕まらなければ、push を止める。

## 実行

```bash
pnpm mutate   # = mutator --since origin/main。差分の mutant だけを測る（exit 2 で品質ゲート落ち）
```

- 設定は root の `mutator.config.json`。node のテストから届かないものは mutate しない: `*.tsx`（component は browser テストで確かめる）、`*.d.ts`、`*.config.ts`、テストと補助（`*.{test,spec}.ts` / `*.test-d.ts` / `*.bench.ts` / `*.fixture.ts`）、Panda の生成物 `styled-system/`、`routeTree.gen.ts`、`worker-configuration.d.ts`、root の `tests/`、`specs/`
- 同時に動く worker は 4 つまで（`maxWorkers`）。機械を占有しないための上限で、結果は変わらない
- 判定は **差分の mutant を 100% kill**。not detected / not infected / not reached が 1 つでもあれば落とす（`thresholds.break: 100` か `--threshold-break 100`）。`mutator.accepted.json` に載せた mutant は数えない
- 初回（`.mutator/` が無い worktree）は全テストの dry run が走るので遅い。2 回目からは変更に関わるテストだけ

## pre-push hook

`.husky/pre-push` は push gate（`scripts/push-gate.ts`）の後にこの mutation gate（`scripts/pre-push-mutate.ts`）を回す。GitHub Actions の Mutation workflow は fork からの PR と手動実行でだけ動く。gate は次の約束で動く。

- mutator は working tree を測る。対象の source に未 commit（staged を含む）か untracked の変更があれば、回さずに止める（dirty-tree guard）。commit するか退避してから push し直す
- push する commit の差分に mutate する source が無ければすぐ通す
- 止めたときは残った mutant を 1 行ずつ出す。テストを足すか、等価な mutant なら理由を付けて accept する

  ```bash
  pnpm exec mutator accept <key> --reason "<なぜ等価か>"
  ```

- `pnpm ship` が同じ差分で済ませていれば回さない（`GATE_PASSED`。`scripts/lib/ship.ts`）。dirty かどうかは ship が検査の前と後に確かめる
- `MUTATOR_SKIP=1 git push` で飛ばせる（dirty でも飛ばす）

## never-default の mutant を accept する前に

`switch` の `default: { const _: never = x; ... }` に出る mutant は、型の上では届かないので「等価」として accept したくなる。accept する前に 2 つ確かめる。

1. **その値が公開入力から届くか。** MCP ツールの引数、HTTP の JSON body、D1 から読んだ行、Queue のメッセージ、WebSocket のメッセージは、型と違う値が実行時に届く。domain の関数や service の内部だけが作る値なら届かない。
2. **届くなら、入口で zod で検証しているか。** 検証が無ければ、生き残った mutant は本物のバグを指している。accept せず、入口（MCP ツールの input schema、Hono の validator、D1 行の parse）に検証を足して mutant を潰す。

例: `list_threads` の `sort: "bump" | "new"` は MCP クライアントが任意の文字列を送れる。zod の `z.enum` で入口を閉じていなければ、never-default の mutant は「未知の sort で黙って壊れる」バグを指している。

accept するときは `--reason` に確かめた結果を書く。

```bash
# 内部の値: 公開入力から届かない
pnpm exec mutator accept <key> --reason "never-default: PostBody kind is built only by toPostBody; not reachable from public input"

# 公開入力から届くが、入口で検証している
pnpm exec mutator accept <key> --reason "never-default: sort comes from MCP list_threads args; validated by z.enum in the tool input schema"
```

## 対象外

この hook が見るのは「変えた source の mutant をテストが捕まえているか」。`--since` は kill していたテストが消えた mutant も拾うが、assertion を弱めただけの変更（`toBe` → `toBeDefined` など）は測れない。テストを弱める diff はレビューで見る。

D1 / Durable Objects を通る処理（`@cloudflare/vitest-plugin` のテストでしか届かないもの）は node のテストから not reached になる。純粋な部分を `packages/domain` に寄せて node のテストで kill するのが先。それでも届かないなら accept で理由を残すか、`MUTATOR_SKIP=1` で push する。
