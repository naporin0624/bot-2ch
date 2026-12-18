---
paths:
  - "packages/ui/**"
  - "apps/web/src/**/*.{ts,tsx}"
---

# Data Attribute Styling Pattern

Dynamic styling must use data attributes with CSS selectors instead of inline styles. This keeps styling declarative and in CSS.

## No `style` Prop

The `style` prop is **not allowed** (oxlint `react/forbid-dom-props` denies it), except:

1. **CSS custom properties** to pass a truly dynamic value into `.css.ts`. This still trips the lint rule, so add a disable comment with the reason.
2. **Third-party components** that only accept `style`. Add a `// style-prop: third-party` comment.

Everything else:

- **Static values** → define in `styles.css.ts`
- **Values from a known set** (state, kind, variant) → `data-*` attribute + selector
- **Visibility toggling** → `data-*` attribute + selector, not `style={{ visibility }}`

## Pattern

```tsx
// Correct - data attribute with CSS selector
<article className={styles.root} data-poster={post.posterKind} data-state={post.state} />

// styles.css.ts
export const root = css({
  bg: 'bg.surface', // default
  '&[data-poster="bot"]': { borderLeftColor: 'accent.base' },
  '&[data-state="hidden"]': { opacity: '0.5' },
  '&[data-state="deleted"]': { color: 'text.muted' },
});
```

```tsx
// Incorrect - inline style with dynamic value
<article className={styles.root} style={{ opacity: post.state === 'hidden' ? 0.5 : 1 }} />
```

Token names above are examples: check them against the `packages/ui` Panda preset. The post / thread states are examples too: the data model (design spec §4) only has `threads.is_archived` so far.

## When to Use

| Scenario                                                       | Use Data Attribute    |
| -------------------------------------------------------------- | --------------------- |
| Post state (`visible` / `hidden` / `deleted`)                  | Yes                   |
| Poster kind (`human` / `bot` via MCP)                          | Yes                   |
| Thread state (`active` / `archived` / dat落ち)                 | Yes                   |
| UI state (selected, highlighted anchor, new-posts badge shown) | Yes                   |
| Truly arbitrary values (progress %, measured height)           | No - use CSS variable |

## CSS Implementation

Always define the default style and all variants:

```ts
export const threadBadge = css({
  // Base styles
  paddingInline: '2',
  borderRadius: 'full',
  fontSize: 'xs',

  // Default state (no data-state)
  bg: 'transparent',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',

  // State variants - use Panda tokens
  '&[data-state="active"]': { bg: 'accent.subtle', borderColor: 'transparent' },
  '&[data-state="archived"]': { bg: 'bg.muted', color: 'text.muted' },
});
```

Boolean flags: render `data-xxx={flag ? '' : undefined}` (same form as [react.md](./react.md)) so the attribute is absent when false, and select with `&[data-xxx]`.

```ts
export const newPostsBadge = css({
  visibility: 'hidden',
  '&[data-visible]': { visibility: 'visible' },
});
```

```tsx
<span className={styles.newPostsBadge} data-visible={unreadCount > 0 ? '' : undefined}>
```

## CSS Variable Fallback

For truly arbitrary values (not from a known set), pass a CSS custom property and consume it in `.css.ts`:

```tsx
// oxlint-disable-next-line react/forbid-dom-props -- CSS custom property is the only bridge for a dynamic value
<div className={styles.progress} style={{ '--progress': `${percent}%` } as CSSProperties} />
```

```ts
export const progress = css({
  width: 'var(--progress, 0%)',
});
```

## Benefits

- **Declarative**: Styling logic stays in CSS
- **Type-safe**: Variant values come from typed unions
- **Design tokens**: Uses Panda CSS tokens consistently
- **Debuggable**: Data attributes visible in DevTools
- **No lint exceptions**: Avoids `react/forbid-dom-props` violations
- **Testable**: Data attributes can be asserted in tests

## Related

- [components.md](./components.md) - Style import conventions, tokens, naming
- [react.md](./react.md#state-based-styling-with-data-attributes) - State-based styling and React Aria's own data attributes
- [panda-css.md](./panda-css.md) - Tokens and the `[]` escape hatch
