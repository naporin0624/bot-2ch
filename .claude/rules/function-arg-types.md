---
description: "Design function parameter / component prop types from the function's own perspective — never propagate caller-side nullability"
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

Design function / method parameter types and component prop types from the **function's own perspective**. Never widen the signature to accommodate what callers happen to hold.

## The rule

- Optional values use `T` (= `T | undefined`) only. Never `T | null` and never `T | null | undefined` in a function's input contract.
- `null` is an upstream / wire-format concern (D1 NULL columns, JSON bodies, `URLSearchParams.get`). Coerce at the boundary — the _caller's_ responsibility — with `value ?? undefined`.
- This applies to every input type: component props, function parameters, method signatures, type aliases used as inputs.

## Why

`null` and `undefined` both mean "absent." Allowing both forces every reader to handle two cases, and leaks an upstream concern (wire NULL) into the function body. Coerce at the boundary; keep the inside working with one absent-case.

## Boundary coercion

Where the boundary is depends on the upstream:

| Upstream                                             | Where to coerce                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| D1 / drizzle rows (nullable columns: `author_trip`, `body_inline`, `body_r2_key`) | In the repository / adapter that maps the row to a domain type |
| Hono request query / params / JSON body              | In the validator or the handler, before calling services           |
| MCP tool input                                       | In the tool handler, right after schema parsing                    |
| TanStack Router search params                        | In `validateSearch` / the route `loader`                            |
| External API / Workers AI / Vectorize responses      | In the client wrapper / parser                                      |

```ts
// GOOD — narrow input contract
type AuthorProps = { name: string; trip?: string };

const AuthorLabel = ({ name, trip }: AuthorProps) =>
  trip === undefined ? <span>{name}</span> : <span>{name}◆{trip}</span>;

// The repository bridges the boundary once
const toPost = (row: PostRow): Post => ({
  no: row.no,
  author: { name: row.authorName, trip: row.authorTrip ?? undefined },
  // ...
});
```

```ts
// BAD — function accommodating the row's nullable shape
type AuthorProps = { name: string; trip?: string | null };
//                                       ^^^^^^^^^^^^^^^ leaks D1's NULL into every consumer

// BAD — same issue, more verbose
type AuthorProps = { name: string; trip: string | null | undefined };
```

## Red flags

- `type Props = { ... | null` — almost always wrong inside a function's input type
- `Foo | null | undefined` anywhere in a function parameter — collapse to `Foo?`
- `if (x === null)` branch inside a pure function (especially in `packages/domain`) — upstream concern leaked inward; coerce earlier

## Does NOT apply to

- **drizzle-inferred row types** (`typeof posts.$inferSelect`) — they describe the wire, where `null` is real. Don't rewrite them. Define the consumed domain type separately and map in the repository.
- **External API response types** — same: they describe upstream reality. Coerce when consuming.
- **Discriminated-union member shapes** where `null` is a deliberate sentinel distinct from `undefined`. Rare; usually a separate variant is cleaner (see the `precise-type-modeling` skill).

## Quick check before writing a `type Props = ...`

1. Is this an _input_ type (consumed by your function/component)? Use `T` or `T?`.
2. Is this an _output_ type (returned by a D1 query / fetch / parser)? `T | null` is fine if upstream uses NULL.
3. If both — split into two types. Define the wire shape and the consumed shape separately.
