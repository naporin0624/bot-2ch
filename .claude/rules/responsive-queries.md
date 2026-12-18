---
description: Components use container queries, layouts use media queries
paths:
  - "packages/ui/**/*.css.ts"
  - "apps/web/src/**/*.css.ts"
  - "apps/web/src/**/*.tsx"
---

Use **container query** in components — respond to the container's own size, not the viewport.
Use **media query** in layout layers — control layout-level changes based on viewport width.

```
┌─── Layout (media query) ──────────────────┐
│  Switch layout based on viewport width     │
│                                            │
│  ┌─── Component (container query) ───┐     │
│  │  Adapt UI based on container size  │     │
│  └───────────────────────────────────┘     │
└────────────────────────────────────────────┘
```

- Component（`packages/ui/src/**`、route の `-components/**`）: 親に `containerType: 'inline-size'` を置き、`'@container (min-width: 400px)'` で自分の幅に合わせる
- Layout / Page（`apps/web/src/routes/__root.tsx` と各 route ファイルの page の骨組み）: Panda の breakpoint（`md: { ... }`）か `@media` で viewport に合わせる

```ts
// component
export const root = css({
  containerType: 'inline-size',
});
export const headerRoot = css({
  flexDirection: 'column',
  '@container (min-width: 400px)': { flexDirection: 'row' },
});

// layout
export const pageRoot = css({
  gridTemplateColumns: '1fr',
  md: { gridTemplateColumns: 'minmax(0, 1fr) 20rem' },
});
```
