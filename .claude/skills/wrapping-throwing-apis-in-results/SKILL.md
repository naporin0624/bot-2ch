---
name: wrapping-throwing-apis-in-results
description: Use when a throwing or rejecting API has to become a neverthrow Result / ResultAsync — a sync throw (JSON.parse, atob, new URL, TextDecoder fatal, parsing in packages/domain) or an async D1 / R2 / Vectorize call through drizzle — about to reach for Result.fromThrowable or a try/catch, writing a lookup that returns `T | undefined`, needing the failed call's own arguments in the error, or making a check-then-write atomic.
---

# Wrapping Throwing APIs in Results

## Overview

The boundary where a throwing call becomes a `Result` is where the leaks happen: a `throw` escaping, a `T | undefined` maybe escaping, or an error built without the context to describe itself. This skill fixes the boundary.

**The convention is a named arrow function with an explicit `Result` / `ResultAsync` return type — NOT `Result.fromThrowable`.** Do not use `fromThrowable` in new code; convert the ones you touch. This matches the `parseJSON` pattern in `.claude/rules/functional-programming.md`.

For what to do with Results afterwards see `chaining-neverthrow-results`; for the error types themselves see `modeling-errors-as-classes`.

## Sync throwing APIs: try/catch → ok/err

```ts
const parseJsonBase64 = (raw: string): Result<unknown, InvalidCursorError> => {
  try {
    return ok(JSON.parse(atob(raw)));
  } catch (e) {
    // catch は raw が見えるスコープにあるので、どの入力で壊れたかをその場でエラーに載せられる
    return err(new InvalidCursorError(raw, { cause: e }));
  }
};

// the Result-returning validator composes outside the try
const parseCursor = (raw: string): Result<Cursor, InvalidCursorError> => parseJsonBase64(raw).andThen((json) => decodeCursor(json, raw));
```

- Named arrow function, **explicit return type** `Result<T, E>` — the annotation is what keeps the error channel a typed union instead of widening.
- `catch (e)` — `e` is `unknown`; build a specific error inline, or map it through the file's shared mapper.
- The try body wraps **the throwing call only** (`JSON.parse`, `atob`, `new URL`, `new TextDecoder('utf-8', { fatal: true }).decode`). One throwing call (or one tightly-coupled statement group) per wrapper.

## Async D1 / R2 / Vectorize: `ResultAsync.fromPromise` inside a named function

D1 through drizzle is async: there is no sync `.get()` / `.run()`. The same rules hold, in `ResultAsync` form. Call `ResultAsync.fromPromise` **inside** the named function, so the error mapper closes over the arguments:

```ts
const insertBoard = (db: DB, values: NewBoard): ResultAsync<void, BoardServiceError> =>
  ResultAsync.fromPromise(db.insert(boards).values(values).run(), (e) =>
    // the mapper sees values.slug: the conflict error is built here, no curried mapper, no .mapErr at the call site
    isUniqueViolation(e) ? new BoardSlugConflictError(values.slug) : toDbError(e, { table: 'boards', slug: values.slug }),
  ).map(() => undefined);
```

`isUniqueViolation` must recognise D1's UNIQUE / PRIMARY KEY violation on `boards.slug`. Do not assume an error shape: pin it with a `@cloudflare/vitest-pool-workers` test that inserts the same slug twice.

## The trap that remains: `T | undefined` escaping

A row reader returns `row | undefined`. Handing that maybe onward makes every caller unwrap it. Fold it **in the same function** as the read — no separate reader/require pair:

```ts
// ✅ SELECT, absence-fold, and error mapping in ONE function. `undefined` never leaves the body.
const requireThreadExists = (db: DB, threadID: string): ResultAsync<{ id: string; boardSlug: string }, ThreadServiceError> =>
  ResultAsync.fromPromise(
    db
      .select({ id: threads.id, boardSlug: threads.boardSlug })
      .from(threads)
      .where(and(eq(threads.id, threadID), isNull(threads.deletedAt)))
      .get(),
    (e) => toDbError(e, { table: 'threads', threadID }),
  ).andThen((row) => (row !== undefined ? okAsync(row) : errAsync(new ThreadNotFoundError(threadID))));
```

Keeping absence a `ThreadNotFoundError` (not a bare `undefined`) is what lets a caller tell "row not there" apart from "the SELECT itself failed" — e.g. recover only the not-found case via `.orElse` and re-propagate `DatabaseError`, so a D1 outage never silently turns into a different write.

**Absence is not always NotFound.** In an availability check the missing row IS the success:

```ts
// ✅ the mirror image — nobody holds the slug, so absence resolves ok
const requireBoardSlugAvailable = (db: DB, slug: string): ResultAsync<void, BoardServiceError> =>
  ResultAsync.fromPromise(db.select({ slug: boards.slug }).from(boards).where(eq(boards.slug, slug)).get(), (e) =>
    toDbError(e, { table: 'boards', slug }),
  ).andThen((row) => (row === undefined ? okAsync(undefined) : errAsync(new BoardSlugConflictError(slug))));
```

Name the function for what it requires (`requireX`, `requireXAvailable`), not for what it fetches (`findX`) — the name is what tells the next reader which polarity applies.

A `requireXAvailable` check followed by an insert is **not** atomic: two writers can both pass the check. Keep the UNIQUE constraint as the real guard and map its violation in the insert (`insertBoard` above); the check only gives a nicer early error.

## Never throw a Result's error to re-catch it

```ts
// ❌ builds a Result, throws its error, and catches it one line later
const createBoard = (db: DB, input: CreateBoardInput): ResultAsync<Board, BoardServiceError> => {
  try {
    const validated = validateBoard(input);
    if (validated.isErr()) throw validated.error;
    ...
  } catch (e) { ... }
};

// ✅ stages compose; each one wraps its own throw
const createBoard = (db: DB, input: CreateBoardInput): ResultAsync<Board, BoardServiceError> =>
  validateBoard(input).asyncAndThen((board) => insertBoard(db, board).map(() => board));
```

The try body (or the promise given to `fromPromise`) wraps **the throwing API call only** — never a Result-returning call, never validation logic. If a try body grows an `if`/`throw`, split it into composed stages.

## Check-then-write that must be atomic: one `db.batch`

Chaining two awaited statements (`requireX(...).andThen(write)`) leaves a gap another Worker's request can slip into. When the check and the write must not interleave — post-number allocation plus the `post_count` update (design spec §4) — put the statements in **one `db.batch([...])`** and wrap the batch as a single `ResultAsync`:

```ts
const allocateAndInsertPost = (db: DB, threadID: string, post: NewPostFields): ResultAsync<{ no: number }, PostServiceError> =>
  ResultAsync.fromPromise(
    db.batch([
      // 1. bump the counter only while the thread is open and below the cap
      db
        .update(threads)
        .set({ postCount: sql`${threads.postCount} + 1`, lastPostedAt: post.createdAt })
        .where(and(eq(threads.id, threadID), lt(threads.postCount, 1000), eq(threads.isArchived, false), isNull(threads.deletedAt)))
        .returning({ no: threads.postCount }),
      // 2. INSERT INTO posts … SELECT id, post_count, … FROM threads WHERE id = ? AND changes() = 1
      insertPostFromCounter(db, threadID, post),
    ]),
    // only UNIQUE(principal, idempotency_key) is a resend; a PK(thread_id, no) collision is a numbering bug → toDbError
    (e) => (isIdempotencyKeyViolation(e) ? new DuplicateIdempotencyKeyError(post.idempotencyKey) : toDbError(e, { table: 'posts', threadID })),
  ).andThen(([bumped]) => {
    const row = bumped[0];
    // 0 rows updated: full, archived, deleted or missing — tell them apart in a follow-up read, still inside this function
    return row !== undefined ? okAsync({ no: row.no }) : classifyNotBumped(db, threadID);
  });
```

- The batch is the atomic unit: D1 runs its statements in one transaction.
- How `changes()` behaves inside a D1 batch is not verified yet (design spec §4): pin it with a pool-workers test before relying on it.
- `isIdempotencyKeyViolation` must tell the two constraints on `posts` apart (by the constraint / column named in D1's error message, pinned by a pool-workers test). Mapping every UNIQUE violation to the duplicate error would report a numbering bug as a harmless retry.
- An idempotent resend (same `(principal, idempotency_key)`) returns the existing post with `duplicate: true`; it is not an error at the MCP boundary. Map the conflict to a dedicated error here and recover it with `.orElse` into the "duplicate" success.

## Quick reference

| Situation | Do |
| --- | --- |
| Sync throwing call → Result | Named arrow fn, try/catch, `ok`/`err`, explicit `Result<T, E>` return type |
| Async D1 / R2 / Vectorize call → Result | Named arrow fn returning `ResultAsync<T, E>`, `ResultAsync.fromPromise` inside it |
| Error message needs the call's arguments | Build the error in the catch / `fromPromise` mapper — the args are in scope |
| Reader returns `row \| undefined` | Fold to `errAsync(NotFoundError)` with `.andThen` in the same function |
| Missing row means "available" | Fold to `ok`, and name the helper `requireXAvailable` |
| Validation then write | `validate(...).asyncAndThen(write)` — never `throw validated.error` inside a try |
| Check and write must not interleave | One `db.batch([...])` wrapped as one `ResultAsync` |
| Touching a legacy `fromThrowable` site | Convert it to this shape in the same change |

## Red flags

- `Result.fromThrowable` in new or newly-touched code
- a `try` body containing `if`/`throw` on a Result's error, or calling anything that already returns a Result
- `| undefined` in the return type of anything other than the raw drizzle `.get()` expression itself
- a curried error mapper (`toXError(arg) => (e) => ...`) applied via `.mapErr` at the call site — move it into the catch / `fromPromise` mapper
- `ResultAsync.fromPromise` called by the caller around someone else's function, instead of inside the named wrapper
- missing return-type annotation on the wrapper (the error union silently widens)
- a check and a write that must be atomic, chained as two awaited statements instead of one `db.batch`
- `andThen` nested inside `andThen` inside `andThen`
