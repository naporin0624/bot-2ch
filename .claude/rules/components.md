---
paths:
  - "packages/ui/**"
  - "apps/web/src/**/*.{ts,tsx}"
---

# Component Development Rules

## Colocation Principle

Keep all related files for a component in the same directory. This ensures maintainability and makes it easy to understand, test, and delete components as a unit.

### Directory Structure

Each component MUST follow this structure:

```
<component-name>/
├── index.tsx                    # Component implementation & exports
├── styles.css.ts                # Panda CSS styles (recipes, patterns)
├── <component-name>.test.tsx    # Unit tests
└── <component-name>.browser.test.tsx  # Browser-mode tests (optional)
```

### Example

```
post-card/
├── index.tsx
├── styles.css.ts
├── post-card.test.tsx
└── post-card.browser.test.tsx
```

### Function Modules (utilities, hooks, services, etc.)

```
module-name/
├── index.ts               # Module implementation & exports
└── module-name.test.ts    # Module tests
```

See [colocation.md](./colocation.md).

### Nested Components Example

```
packages/ui/src/
├── button/
│   ├── index.tsx
│   ├── styles.css.ts
│   └── button.test.tsx
└── anchor-popover/
    ├── index.tsx
    ├── styles.css.ts
    └── anchor-popover.test.tsx
```

## Rules

- Use **kebab-case** for all directory and file names (oxlint `unicorn/filename-case`; TanStack Router route files under `apps/*/src/routes/**` are exempt)
- `index.tsx` / `index.ts` is the single entry point for each module
- Styles must be in `styles.css.ts` (Panda CSS), not inline or separate CSS files
- Test files use the module name: `<module-name>.test.tsx` or `<module-name>.test.ts`
- Never scatter related files across different directories

## Extracting Components

Extract a render block into its own component when:

- it uses a closure helper that reads hook state (e.g. `getPost(no)` over a `useSuspenseQuery` result), or
- the same JSX structure and prop pattern repeats 2+ times.

After extraction, pass data explicitly via props, never through closures. Destructure hook results directly instead of wrapping them in lookup helpers.

```tsx
// Bad — closure over hook state
const Thread = () => {
  const { data } = useSuspenseQuery(threadQueryOptions(threadID));
  const getPost = (no: number) => data.posts.find((p) => p.no === no);
  return <AnchorPreview post={getPost(anchorNo)} />;
};

// Good — explicit props
const AnchorPreview = ({ post }: { readonly post: Post | undefined }) => { /* ... */ };
```

## Styling with Panda CSS

### Tokens First

Use Panda CSS design tokens first; raw values on token properties fail the type check:

```ts
// Correct - using design tokens
export const root = css({
  color: "text.primary",
  bg: "bg.surface",
  padding: "4",
  gap: "2",
  fontSize: "md",
  borderRadius: "lg",
});

// Incorrect - hardcoded values
export const root = css({
  color: "#333333",
  backgroundColor: "#0066cc",
  padding: "16px",
});
```

Token names come from the `packages/ui` Panda preset (derived from Genovese: `bg.*`, `text.*`, `border.*`, `accent.*`, `danger.*`, ...). Check the preset for the exact names.

**If no token fits** (details: [panda-css.md](./panda-css.md)): a one-off value goes in the `[]` escape hatch (`'[18px]'`). A reused value becomes a token: propose it with `AskUserQuestion` before adding it. Write no new color literals (hex / `rgb()` / `hsl()` / `oklch()`): use a color token, or inside `[]` compose from `var(--colors-*)`.

### Container Queries Over Media Queries

Prefer container queries for responsive behavior:

```ts
export const root = css({
  flexDirection: "column",
  "@container (min-width: 400px)": {
    flexDirection: "row",
  },
});
```

### Style Import Convention

Component files MUST import styles using namespace imports:

```tsx
// Correct
import * as styles from "./styles.css";

// Incorrect
import styles from "./styles.css";
import * as css from "./styles.css";
```

### Style Naming Rules

(File / directory naming: [naming.md](./naming.md).)

| Rule           | Correct      | Incorrect                                          |
| -------------- | ------------ | -------------------------------------------------- |
| Root element   | `root`       | `container`, `wrapper`, `outer`, `inner`, `box`    |
| Sub-containers | `headerRoot` | `headerContainer`, `headerWrapper`, `headerBox`    |
| Max 3 words    | `postAuthor` | `threadPostItemAuthorTrip`                         |

### No Child Selectors

```ts
// Incorrect
export const root = css({
  "& h3": { fontSize: "1.5rem" },
});

// Correct - separate styles
export const root = css({ padding: "4" });
export const title = css({ fontSize: "lg" });
```

**Allowed selectors**: `&:hover`, `&:focus`, `&:nth-child()`, `&::placeholder`, `&[disabled]`, `&[data-*]`

Dynamic styling uses `data-*` attributes, not `style` (see [data-attribute-styling.md](./data-attribute-styling.md)).

## Accessibility

Use **react-aria-components** as the foundation for interactive components.

Reference: https://react-aria.adobe.com/llms.txt

```tsx
import { Button, type ButtonProps } from "react-aria-components";

export const PrimaryButton = (props: ButtonProps) => {
  return <Button className={styles.root} {...props} />;
};
```

## Testing

The plan (design spec §10) is **Vitest browser mode** for `packages/ui`, run in CI. `packages/ui` does not exist yet; the planned config (`vitest.browser.config.ts`, Playwright provider, `*.browser.test.tsx`) and test patterns are in [testing.md](./testing.md).

```tsx
import { describe, it, expect } from "vitest";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

describe("Button", () => {
  it("should render children", async () => {
    render(<Button>Click me</Button>);
    await expect.element(page.getByRole("button", { name: "Click me" })).toBeVisible();
  });
});
```
