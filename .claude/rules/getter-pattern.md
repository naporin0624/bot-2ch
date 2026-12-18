---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Getter Pattern for Object Literals

When building an object literal where each property has its own derivation logic, use getter syntax instead of ternary expressions or intermediate variables.

## Required Pattern

A thread route's `head()` (TanStack Start), built from the loader data:

```typescript
export const Route = createFileRoute('/$board/$threadId')({
  loader: ({ context, params }) => context.queryClient.query(threadQueryOptions(params.threadId)),
  head: ({ loaderData }) => ({
    meta: buildThreadMeta(loaderData),
  }),
  component: ThreadPage,
});

const buildThreadMeta = (thread: ThreadView | undefined) => {
  const fields = {
    get title() {
      if (thread === undefined) return SITE_NAME;
      return `${thread.title} - ${thread.boardTitle} | ${SITE_NAME}`;
    },
    get description() {
      return thread?.firstPostExcerpt ?? SITE_DESCRIPTION;
    },
    get ogImage() {
      const image = thread?.firstImage;
      if (image === undefined) return undefined;
      return toImageURL(image.r2Key);
    },
  };
  return toMetaTags(fields);
};
```

## Avoid Pattern

```typescript
// Avoid - intermediate variables and ternaries
const title = thread !== undefined ? `${thread.title} - ${thread.boardTitle} | ${SITE_NAME}` : SITE_NAME;
const description = thread?.firstPostExcerpt ?? SITE_DESCRIPTION;
const image = thread?.firstImage;
const ogImage = image !== undefined ? toImageURL(image.r2Key) : undefined;

return toMetaTags({ title, description, ogImage });
```

## Why

- **Early return**: Each getter can use guard clauses and early returns, avoiding nested ternaries
- **Encapsulation**: Derivation logic is scoped to the property it belongs to
- **Readability**: Complex branching stays flat and linear

This pattern is an alternative to extracting named helper functions (see [functional-programming.md](./functional-programming.md)) when the derivation logic is tightly coupled to a specific property in an object literal.

## Caveat

Getters re-evaluate on every property access. This pattern is appropriate for objects that are consumed immediately (e.g., returned metadata objects). Do not use it for long-lived objects where repeated evaluation would be wasteful or produce inconsistent results — and don't put getters in objects that are serialized or cached (loader data, TanStack Query cache, JSON responses). Read them into plain values first.

## When to Use

| Scenario                                   | Use Getter                 |
| ------------------------------------------ | -------------------------- |
| Property needs early return / guard clause | Yes                        |
| Property has multi-step derivation         | Yes                        |
| Simple fallback (`a ?? b`)                 | Either is fine             |
| Property is a plain constant               | No - use direct assignment |

## When NOT to Use

- Class instances: use method shorthand (see [function-style.md](./function-style.md))
- Shared state or side effects: getters should remain pure
- Long-lived objects accessed multiple times: use plain properties
