---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Per-Kind Behaviour Lives in the Kind's Define

tag 付き union の「種類ごとに中身が違う振る舞い」（同値判定、ラベル、変換、既定値）は、種類ごとの define ファイルの meta に置く。使う側の switch や反射に書かず、使う側のファイルに別表（`{ inline: …, r2: … }` の object literal）も作らない。Haskell の型クラス（`Eq` の instance）と同じ考え方。

## When to Use

- tag 付き union の 2 値を比べる関数（`sameX` / `xEqual`）を書くとき
- 種類ごとに違う label / 変換 / 判定を、複数の場所から使う関数として書くとき
- 種類を 1 つ足すたびに、同じ switch や表を何か所も直すことになっているとき

その場で 1 回だけ分岐して値を選ぶ処理は対象外。それは `branching-modeled-state-with-switch` skill の exhaustive `switch` で書く。prefix で族を判定する場合（exact な tag ではない）は `prefix-match-processor` skill。

## Shape

例: レス本文の置き場所（設計書 §5。64 KiB 以下は D1 に inline、超えたら R2）。

```
post-body/
├── define-post-body-kind.ts   definePostBodyKind<Fields>()({ kind, equal, … })
├── kinds/inline.ts            種類ごとに 1 ファイル。equal などの instance はここ
├── kinds/r2.ts
├── post-body-metas.ts         POST_BODY_KIND_BY_KIND = { inline: inlineMeta, r2: r2Meta }
├── post-body.ts               kind / 値の型を metas から導出し、metas を kind で引く
└── post-body.test-d.ts        種類の網羅と、equal が欠けたら @ts-expect-error
```

```typescript
// kinds/r2.ts — ✅ eq は種類の meta に置く
export const r2PostBodyMeta = definePostBodyKind<{ readonly key: string; readonly bytes: number }>()({
  kind: 'r2',
  equal: defineEqual((a, b) => a.key === b.key),
});
```

```typescript
// post-body.ts — ✅ registry を mapped type として受けて kind で引く（新しい object literal は作らない）
const EQUALS: { readonly [K in PostBodyKind]: { readonly equal: Equal<PostBodyOf<K>> } } = POST_BODY_KIND_BY_KIND;

const isKind = <K extends PostBodyKind>(kind: K, body: PostBody): body is PostBodyOf<K> => body.kind === kind;
const sameOfKind = <K extends PostBodyKind>(kind: K, a: PostBodyOf<K>, b: PostBody): boolean => isKind(kind, b) && EQUALS[kind].equal(a, b);

export const samePostBody = (a: PostBody, b: PostBody): boolean => sameOfKind(a.kind, a, b);
```

kind は引数で別に渡す。`a: PostBodyOf<K>` から `a.kind` を読むと `K` に絞られず、`EQUALS[a.kind]` が `K & 'inline'` などに広がって typecheck が落ちる。

```typescript
// ❌ 種類ごとの比較を switch に並べる
switch (a.kind) {
  case 'inline': return b.kind === 'inline' && a.text === b.text;
  case 'r2': return b.kind === 'r2' && a.key === b.key;
}

// ❌ 使う側のファイルに別表を作る（種類の定義から離れる）
const EQUALS = { inline: { equal: defineEqual(…) }, r2: { equal: defineEqual(…) } };

// ❌ 反射で全キーを浅く比べる（型に無いキーまで比べる）
const sameValue = (a: object, b: object) => Object.keys(a).every((k) => a[k] === b[k]);
```

## Why

- 種類を足すときは、その種類の define ファイル 1 つと metas の 1 行で済む。equal を書き忘れると define の型で落ち、metas に足し忘れると mapped type で落ちる
- switch や別表は、種類の知識を使う側に散らばらせる
- 反射は型の外のキーまで比べる。plugin 配列は網羅を型で強制できない

層の都合で define に入れられないとき（`packages/domain` は UI を import できない、など）は、その層の種類ごとの記録に寄せ、なぜ分けたかを PR に書く。
