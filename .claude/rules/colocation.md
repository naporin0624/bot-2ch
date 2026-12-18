---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Colocation Pattern

Functions and their tests are colocated: the test sits right next to the implementation.

## Directory Structure

A module with one implementation file is a file plus its test:

```
<function-name>.ts
<function-name>.test.ts
```

A module that needs more than one file (styles, private helpers, fixtures) becomes a directory whose `index.ts(x)` holds the implementation:

```
<module-name>/
├── index.ts(x)                 # Implementation (not a re-export barrel)
├── <helper>.ts
└── <module-name>.test.ts(x)
```

### Example

`packages/domain` uses flat files (design spec §3.3, [packages-domain.md](./packages-domain.md)):

```
packages/domain/src/
├── trip.ts                 # Pure function
├── trip.test.ts
├── post-number.ts
├── post-number.test.ts
├── cursor.ts
└── cursor.test.ts
```

Components are directories (`index.tsx` + `styles.css.ts` + test; see [components.md](./components.md)).

## Benefits

- **Discoverability**: Tests are right next to implementation
- **Easy to move**: Move or delete the pair (or the directory) as a unit
- **Clear scope**: Each file / directory has a single responsibility
- **Mutation testing**: `@mizchi/mutator` mutates the implementation and runs the colocated tests against it. A function without a colocated test shows up as surviving mutants.

## When to Use

| Scenario                   | Colocation |
| -------------------------- | ---------- |
| Pure functions (testable)  | Yes        |
| Grouping related functions | Yes        |
| Utility modules            | Yes        |

## Import Pattern

Import the module that holds the implementation directly. No re-export barrels (see [no-barrel.md](./no-barrel.md)).

```typescript
import { toTrip } from './trip';
import { nextPostNumber } from './post-number';
import { PostCard } from './components/post-card'; // directory whose index.tsx is the implementation
```

## Test Discovery

The root `vitest.config.ts` lists `projects`: each package / app opts in by shipping its own `vitest.config.ts` (`packages/*/vitest.config.ts`, `apps/*/vitest.config.ts`), plus a `root` project for `tests/**`. Colocated `*.test.ts` files are found through the package's own config. See [testing.md](./testing.md).

```bash
# Run tests for a specific directory
pnpm test packages/domain/
```
