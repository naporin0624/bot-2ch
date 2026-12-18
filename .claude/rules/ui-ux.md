---
paths:
  - 'apps/web/src/routes/**/*.{ts,tsx}'
  - 'packages/ui/**/*.{ts,tsx,css.ts}'
---

# UI/UX Design Guidelines

1. Create wireframes using ASCII diagrams
2. Create screen design documents based on wireframes

## Density Follows the User's Mental Model

When asked to "match the existing X", **measure X first**. What should match are the tokens —
dialog padding, `maxW`, title style, the action row's gap. The spacing *between* elements does not
have to be copied mechanically. Surfaces with different roles are allowed to have different density.

| Kind | Example | Gap between elements | Why |
| --- | --- | --- | --- |
| Decision / preparation | 確認 dialog（削除の確認など） | 0 – 小さく、まとめて 1 塊に | 読んで Yes/No を選ぶだけ。1 塊の方が早く目に入る |
| Edited in real time | 投稿フォーム（名前、本文、画像、送信） | 要素ごとに少し空ける | label、input、警告、ボタンがそれぞれ別に変わる。詰めると何が変わったか見えない |

## Before Adding a Spacing Token

既存の `styles.css.ts` で実際に使われている gap / padding を数えてから決める。semantic な spacing token は、
3〜4 の実例が同じ値に落ち着くまで足さない。先に足した token は使われずに残りやすい。足すときは
`panda-css.md` の手順（AskUserQuestion で名前を提案）に従う。

## Padding vs Margin / Gap

- `padding`: component 自身の境界の内側（端から子までの距離）
- `gap`（なければ `margin`）: 兄弟の component どうしの距離。親が `gap` で並べ、子は自分の外側に margin を持たない

```
┌─── Component ───────────────┐
│  ← padding (inner space) →   │
│   ┌── Child ──────────┐     │
│   └───────────────────┘     │
└─────────────────────────────┘
      ↕ gap / margin (outer space)
┌─── Sibling ─────────────────┐
└─────────────────────────────┘
```

## Motion

`prefers-reduced-motion: reduce` を尊重する（設計書 §9）。新着レスの追従スクロールやバッジの出入りも、reduce のときは動きを止めて即時に切り替える。preset 側の扱いは `packages/ui/src/preset.ts` を見る。
