---
paths:
  - "apps/web/**/*.css.ts"
  - "packages/ui/**/*.css.ts"
---

# Panda CSS Tokens and the `[]` Escape Hatch

`packages/ui/panda.config.ts` sets `strictTokens: true`（`apps/web` の Panda 設定も同じにする）. On a property that has a token scale (spacing, sizes, colors, radii, font sizes, shadows…), a raw value such as `'16px'` or `'#333333'` is a **type error** (`pnpm typecheck`, also run by the pre-commit hook). Panda still emits the CSS; only the type check stops it.

A value wrapped in brackets (`'[16px]'`) is Panda's escape hatch: it type-checks and is emitted as written. A bare `var(--x)` also passes without brackets. On a property with no token scale (`gridTemplateColumns`, `aspectRatio`, `transform`…) raw CSS type-checks, and `[]` or no `[]` emit the same declaration.

Styles import from `#styled/css`（`package.json` の `imports`）。

## When to Use

Writing or reviewing any `*.css.ts`. Choose in this order:

1. **A token** (`padding: '4'`, `color: 'text.primary'`). Tokens come from `@pandacss/preset-panda` and `packages/ui/src/preset.ts`.
2. **`[]` for a value no token fits**: a one-off dimension outside the scale (`'[18px]'`), a `calc()` on a token property. Write `token(...)` inside the brackets to keep the calc tied to tokens: `maxWidth: '[calc(100% - token(spacing.4) * 2)]'` emits `var(--spacing-4)`.
3. **A new token** when the value is reused across components or carries design meaning. Propose a semantic name with `AskUserQuestion` and add it to `packages/ui/src/preset.ts` after approval.

Colors are tokens. Do not write new color literals (hex, `rgb()`, `hsl()`), bracketed or not. A color inside `[]` is composed only from `var(--colors-*)`, `transparent` and runtime variables: gradients and `color-mix()` over `var(--colors-accent-base)`, focus rings, `'[var(--swatch-color, transparent)]'`. 既存の literal（dialog の scrim など）は例外であって前例ではない。

## Pattern

```ts
import { css, cva } from '#styled/css';

// ✅ tokens first, [] only where no token fits
export const root = css({
  padding: '4',
  color: 'text.primary',
  width: '[18px]',
  maxWidth: '[calc(100% - token(spacing.4) * 2)]', // calc on a token property
  gridTemplateColumns: 'auto minmax(0, 1fr)',      // no token scale: brackets optional
});

// ❌ type errors under strictTokens
export const root = css({ padding: '16px', color: '#333333' });
```

Variants は `cva()` で書き、状態は `data-*` で切り替える（`react.md`）。

```ts
export const badge = cva({
  base: { display: 'inline-flex', alignItems: 'center', borderRadius: 'md' },
  variants: {
    size: {
      sm: { padding: '1', fontSize: 'sm' },
      md: { padding: '2', fontSize: 'md' },
    },
  },
});
```

### Write real spaces inside `[]`

`_` is **not** turned into a space here. `'[5px_8px]'` emits `padding: 5px_8px`, which the browser drops.

```ts
gridTemplateColumns: '[8rem repeat(var(--cols), minmax(0, 1fr))]', // ✅
padding: '[5px_8px]',                                               // ❌ invalid CSS
```

### Constants inside `[${X}px]`: same file, no arithmetic

Panda extracts styles statically. In a template value it resolves only constants declared in the **same styles file** (`export const RAIL_PX = 20` → `` `[${RAIL_PX}px]` ``).

- A constant **imported from another file** is not resolved: no CSS is emitted, and the type check still passes.
- **Arithmetic** in the template is concatenated as strings: with `A = 3, B = 4`, `` `[${A + B}px]` `` emits `34px`.

So declare the constant in the styles file that uses it and export it from there when TS code needs it, and write the computed value instead of an expression. When another styles file needs the same value, the defining file exports the style as `css.raw` and the consumer merges it first:

```ts
// a/styles.css.ts
export const RAIL_PX = 20;
export const railGutter = css.raw({ paddingRight: `[${RAIL_PX}px]` });

// b/styles.css.ts
import { railGutter } from '../a/styles.css';
export const root = css(railGutter, { display: 'grid' });
```

Check what was emitted with `pnpm exec panda debug --outdir <scratchpad>`, which writes one `.css` per styles file.

## Overlapping Conditions in One css()

Inside one `css()`, two conditions that can be true at the same time must not set the same property at equal specificity. Rule order is not stable: styles from the `@bot-2ch/ui` buildinfo are emitted first, so a shared atomic class can move ahead of yours. Make the conditions mutually exclusive, e.g. `'&[data-focused]:not([data-hovered])'` next to `'&[data-hovered]'` (react-aria sets both on a hovered ComboBox option). The check is `packages/ui/scripts/css-layer-set-diff.mts`（`panda cssgen` の出力 2 つを比べる）.

## Why

- Tokens keep spacing and color consistent and are where colors are designed to meet WCAG 2.1 AA. `[]` exists for the long tail, so it is allowed, not a violation.
- The two traps above fail silently: the type check passes and the CSS is wrong or missing. Only the emitted CSS shows them.

## References

- `packages/ui/src/preset.ts` — token definitions（`prefers-reduced-motion` の扱いもここ）
- `packages/ui/panda.config.ts` — `strictTokens`, `importMap: '#styled'`
- [data-attribute-styling.md](./data-attribute-styling.md) — runtime values go through CSS variables
