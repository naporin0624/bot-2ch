---
paths:
  - "packages/**/*.{ts,tsx}"
  - "apps/**/*.{ts,tsx}"
---

# Early Return & Minimal Branching

Prefer guard clauses, early returns, and flat control flow. Minimize `else` blocks and nesting depth.

Note: `no-else-return` lint rule already catches `else` after `return`. This rule covers broader patterns the linter cannot enforce.

## Guard Clauses

Return early for invalid/edge cases at the top. Happy path comes last. Error values are classes (see the `modeling-errors-as-classes` skill).

```typescript
// ✅ Correct - guard clauses
const checkPostable = (thread: Thread | undefined): Result<Thread, PostError> => {
  if (thread === undefined) return err(new ThreadNotFoundError());
  if (thread.isArchived) return err(new ThreadArchivedError(thread.id));

  return ok(thread);
};

// ❌ Forbidden - nested if/else
const checkPostable = (thread: Thread | undefined): Result<Thread, PostError> => {
  if (thread !== undefined) {
    if (!thread.isArchived) {
      return ok(thread);
    } else {
      return err(new ThreadArchivedError(thread.id));
    }
  } else {
    return err(new ThreadNotFoundError());
  }
};
```

## Ternary for Simple Two-Branch Expressions

When both branches are short expressions (not statements), use ternary or conditional call.

```typescript
// ✅ Correct - ternary
const sort = c.req.query('sort') === 'new' ? 'new' : 'bump';
return c.json(await listThreads(board, sort));

// ❌ Avoid - if/else for simple value selection
if (c.req.query('sort') === 'new') {
  return c.json(await listThreads(board, 'new'));
} else {
  return c.json(await listThreads(board, 'bump'));
}
```

```typescript
// ✅ Correct - conditional variable + single call
const body = input.bodyBytes > INLINE_LIMIT ? toR2Body(input) : toInlineBody(input);
await repository.insertPost({ ...input, body });

// ❌ Avoid - if/else that only changes one argument
if (input.bodyBytes > INLINE_LIMIT) {
  await repository.insertPost({ ...input, body: toR2Body(input) });
} else {
  await repository.insertPost({ ...input, body: toInlineBody(input) });
}
```

## Max Nesting: 2 Levels

If nesting exceeds 2 levels, extract a helper or use early return with `continue`.

```typescript
// ❌ Too deep
for (const post of posts) {
  if (post.state === 'visible') {
    for (const image of post.images) {
      if (image.mime !== 'image/gif') {
        // deep logic
      }
    }
  }
}

// ✅ Flat with continue + helper
const processImage = (image: PostImage) => {
  if (image.mime === 'image/gif') return;
  // logic at flat level
};

for (const post of posts) {
  if (post.state !== 'visible') continue;
  for (const image of post.images) {
    processImage(image);
  }
}
```

## Strategy Selection Pattern

When several functions would each branch on the same mode (e.g. the search `mode`), choose a **strategy object once** and pass the object around. Callers call `strategy.xxx()` and do not branch at all.

```typescript
// ✅ Correct - select once (exhaustive switch), then use the object
type Searcher = { readonly search: (query: string, board?: string) => ResultAsync<readonly Hit[], SearchError> };

const selectSearcher = (mode: SearchMode, deps: SearchDeps): Searcher => {
  switch (mode) {
    case 'keyword':
      return createFTSSearcher(deps.db);
    case 'semantic':
      return createVectorSearcher(deps.vectorize, deps.ai);
    case 'hybrid':
      return createHybridSearcher(deps);
  }
};

const searcher = selectSearcher(mode, deps);
const hits = searcher.search(query, board);

// ❌ Avoid - every step branches on the mode again
if (mode === 'keyword') {
  hits = await searchFTS(query, board);
} else if (mode === 'semantic') {
  // ...
}
```

The selection itself is a `switch`, not a `{ keyword: ..., semantic: ... }[mode]` lookup map. A lookup map that consumes a union / tag is forbidden by the `branching-modeled-state-with-switch` skill.

## Switch for Discriminated Unions

Branching on a discriminated union, a `status` / `kind` / `type` tag, or a nested union inside a `case` follows the `branching-modeled-state-with-switch` skill: exhaustive `switch`, no `if` / `else if` chain, no lookup map, and extract a nested union's `case` body into its own function that switches again.

### Inverted Status Check → success-return + default

When the existing code is `if (x !== success) { handleFailure }` (success implicit), flip to a `switch` with explicit success `case` (early return) and `default` for the cold path. Makes the success status visible at the call site. This applies directly to the `hono/client` (`hc`) calls in `apps/web`.

```typescript
// ✅ Correct - explicit success case + default for failure
const fetchPostsAfter = async (threadID: string, afterNo: number): Promise<readonly Post[]> => {
  const res = await client.api.threads[':id'].posts.$get({
    param: { id: threadID },
    query: { after: String(afterNo) },
  });
  switch (res.status) {
    case 200:
      return (await res.json()).posts;
    default: {
      const data = await res.json();
      throw new FetchPostsError(res.status, data);
    }
  }
};

// ❌ Avoid - inverted check hides the success status
const fetchPostsAfter = async (threadID: string, afterNo: number): Promise<readonly Post[]> => {
  const res = await client.api.threads[':id'].posts.$get({ /* ... */ });
  if (res.status !== 200) {
    const data = await res.json();
    throw new FetchPostsError(res.status, data);
  }
  return (await res.json()).posts;
};
```

### Switch Style Rules

- **Block scope each `case` with `{ }`** when declaring `const` / using `await` — avoids fall-through declaration leaks.
- **`break;` after side-effect cases**, **`return …;`** when the case is terminal.
- **`default:` last** for "everything else" (log, throw, fallback).
- **No `case 200: break;` solely to silence default** — invert the check and use `default` for the cold path (see above).
- **No `case` fall-through** unless intentional and commented.

## Summary

| Pattern                            | Use When                                         |
| ---------------------------------- | ------------------------------------------------ |
| Guard clause + early return        | Validating preconditions                         |
| Ternary                            | Selecting between two short expressions          |
| Conditional variable + single call | Two branches differ only in argument             |
| `continue` in loops                | Skipping invalid items                           |
| Extract helper function            | Nesting exceeds 2 levels                         |
| Strategy object (selected once)    | Many steps would branch on the same mode         |
| Exhaustive `switch`                | Discriminated union / status dispatch            |
