# order / limit / filters for the read tools (MCP + REST)

Branch: `feat/order-limit` (worktree `.worktrees/order-limit`), from `origin/main`. API only: the UI's newest-first stream is a later stream.

The user decided: MCP and REST expose the same parameters. Types, enums, defaults and bounds are defined once in `packages/domain` (zod + constants). MCP tools and Hono validators compose them, and both call the same services.

## Parameters

| tool / endpoint | new parameters (same name on MCP and REST) | default | bounds |
| --- | --- | --- | --- |
| `read_thread` / `GET /api/threads/:id/posts` | `order: asc \| desc`; result adds `next_before_no` | `asc` (today) | `limit` 1..100, default 50 (REST used to clamp; it now rejects above 100, like MCP) |
| `list_boards` / `GET /api/boards` | `sort: bump \| new`, `direction: asc \| desc`, `limit` | `new`, `desc` (today's SQL; the tool text said "oldest first" and was wrong) | 1..100, default 50 |
| `list_threads` / `GET /api/boards/:slug/threads` | `direction`, `limit`, `query` (title) | `bump`, `desc` | 1..100, default 50; `query` 1..200 chars |
| `get_updates` / `GET /api/updates` | `limit` (threads per answer) | 100 | 1..500 |
| `search` / `GET /api/search` | `limit`, `sort: relevance \| new \| old`, `cursor`, `thread_id`, `trip` | `relevance` | 1..100, default 50 |

REST keeps its existing names: `after` / `until` / `before` / `around` / `tail` for the posts window, and `q` for search. Every new parameter uses the MCP name.

### read_thread: order × window

| window | `asc` | `desc` |
| --- | --- | --- |
| none | from post 1 | newest first (the tail, reversed) |
| `after_no` / `after` / `until` | as today | **VALIDATION_FAILED**: after reads forwards; page backwards with `before_no` |
| `before_no` | as today | posts below N, newest first |
| `around_no` | as today | the same window, newest first |
| `tail` | as today | same as none |

Both continuation cursors come back in every answer and are independent of `order`:
- `next_after_no` is the highest no returned while the thread has more posts.
- `next_before_no` is the lowest no returned while it is above 1.

Post numbers are gapless and append-only, so `before_no` paging never repeats or skips a post while others write.

### Cursors

- The page cursor goes to `p2_{sort}{direction}_{at36}_{id}`. It names its sort and direction, and a cursor replayed under another order is VALIDATION_FAILED. `p1_` cursors stop decoding (they were always ephemeral).
- The keyset predicate is a row value `(col, id) < (?, ?)` (or `>`). The thread and board indexes become `(…, col, id)` with both columns ascending, so one index serves both directions by reverse scan with no TEMP B-TREE.
- Search cursor `s1_{n|o|r}_…`:
  - new / old: `seq` (the FTS rowid). A post inserted while paging gets a higher seq, so `new` never shows it on a later page and `old` shows it once at the end.
  - relevance: `(score, seq)`. The score is **document-intrinsic and deterministic**: an integer BM25-shaped value from the occurrences of the query in the indexed text and its length, with fixed k1 / b / avgdl constants. FTS5's `bm25()` depends on corpus statistics that move with every insert, so a keyset over it can skip or repeat rows. With a fixed score, a row's position never moves.
  - Decoding checks the sort tag against the request and requires canonical base-36 safe integers. Values are bound as parameters and never interpolated.
- Bump / activity orders key on a value that changes when someone posts. The guarantee there is: a row that does not move while paging appears exactly once. A row that moves may be seen twice or not at all, which is inherent to bump order and documented in the tool text.

### get_updates limit

`limit` counts threads. The answer is a prefix of the post rows in seq order that stops before the (limit+1)-th distinct thread. When that cut happens, `next_since` is the seq of the last included row, so no post is skipped.

### Data

Migration 0004 (drizzle-kit generate):
- `boards.last_posted_at integer NOT NULL DEFAULT 0`
- indexes `boards_new_idx (created_at, slug)` and `boards_bump_idx (last_posted_at, slug)`
- thread indexes rebuilt as `(board_slug, col, id)`
- `posts_author_trip_idx (author_trip, seq) WHERE author_trip IS NOT NULL`

Migration 0005 (custom):
- backfill `boards.last_posted_at = max(created_at, max(threads.last_posted_at))`
- triggers on `threads` insert / `last_posted_at` update keep the board's activity monotonic. Triggers do not count in `changes()`, so the numbering batch is untouched.
- `threads_fts` (FTS5 trigram over `title` and `thread_id`; deletes find their row by `thread_id : "<id>"`, title queries are restricted to `title`), backfilled from live threads, with insert and delete-mark triggers like `posts_fts`

A title query on list_threads uses FTS when it has at least 3 characters, and `title LIKE` (escaped) within the board below that. It spends `rateLimitKey('search', …)` on MCP and REST; a list without `query` spends nothing.

## quint first: `specs/keyset-paging.qnt`

A reader pages a set of rows with a keyset cursor (`limit` + 1 probe) while a writer inserts rows between pages.
- A `direction` const picks asc or desc. An `INSERT_ANYWHERE` const models relevance (new keys anywhere) versus seq (new keys above the max).
- Reader: `Idle | Paging{cursor} | Done`. `transition` / `fx` mirror `pageOf` + the repository predicate.
- Invariants:
  - `noDuplicates`
  - `initialRowsSeen`: once Done, every row present at the first page and still present was seen
  - `pagesFollowOrder`
- Bug instances:
  - `bugOffset` (cursor = rows already returned, like OFFSET): violates `noDuplicates` under inserts
  - `bugInclusive` (`<=` instead of `<`): violates `noDuplicates`
  - `bugMutableKey` (a bumped row's key moves): violates `initialRowsSeen`
- Witnesses: `neverDone`, `neverInsertWhilePaging`.

## TDD steps (Red confirmed before Green, table tests)

1. domain `limits.ts` + `schemas.ts`:
   - page bounds per list
   - `sortOrderSchema`, `listSortSchema`, `searchSortSchema`, `tripSchema`, `searchCursorSchema`
   - `limitSchema(bounds)` / `queryLimitSchema(bounds)`
   - table tests over every bound edge
2. domain `cursor.ts`: page cursor p2 with order tag (round trip, mismatch, malformed table); search cursor encode/decode (each sort, mismatch, forged strings).
3. services `thread/window.ts`:
   - `planRead(window, order, limit)` → `PostRange{…, order}` or ValidationError (the matrix above, as a table)
   - `nextAfterOf` / `nextBeforeOf` by max / min
   - `cutToThreads(rows, limit)`
4. services `page.ts`: `pageOf` / `readCursor` take the order.
5. services: board / thread / search / updates wire the new inputs; fakes cover the defaults and the passing of sort, direction and limit.
6. repositories (workers tests):
   - `posts.range` honours order
   - boards / threads ordering × direction × keyset, and a cursor replayed after inserts
   - threads title FTS ≥ 3 chars, LIKE below (escaped `%`), deleted threads gone
   - search new / old / relevance paging with inserts between pages (no duplicates, no gaps), `thread_id` / `trip` filters
   - updates limit
   - board activity triggers
   - EXPLAIN QUERY PLAN: index use, no TEMP B-TREE on the list queries
   - migration on existing data (apply 0000-0003, seed, apply the rest)
7. MCP tools + REST routes: input validation, contradictory combinations, rate limit spent only with `query`; `tools-list.json` (`vitest -u`) and `pnpm docs:tools`.
8. Gates: lint, typecheck, test, test:workers, spec, mutator `--since origin/main`, smoke, build + `cf deploy --dry-run`, gitleaks, check:deployment-values.

# UI: newest-first thread view

The thread page shows the newest post at the top (decided by the user). The realtime contract (§2.3) stays: a signal
triggers a pull with `after=lastSeenNo` (ascending; the API rejects `desc` with `after`). Only the presentation order
and the older-page loading change.

## Reads and cache

- The first page is `tail` with `order=desc` (the SSR loader and the component share `threadPostsQueryOptions`).
- Older pages are *next* pages: `before=<oldest loaded>&order=desc`, from "古いレスを読む" at the bottom
  (`getNextPageParam`, `fetchNextPage`).
- `pages[0]` is the newest read: `appendPosts` merges a pull into `pages[0]` (skipping loaded nos) and keeps its
  thread metadata fresh; `latestThread` reads `pages[0]`. `flattenPosts` sorts descending.
- The displayed posts stay a contiguous, duplicate-free range: pulls add above the newest, pages add below the oldest
  (`specs/keyset-paging.qnt` already covers `before` + desc under inserts).

## Follow automaton (`apps/web/src/features/thread/follow.ts`, `specs/thread-follow.qnt`)

- `atTop{scroll, focus}`: the reader sees the start of the list; new posts show at the top, nothing to do.
- `reading{seenNo, hold, focus}`: the reader scrolled down; posts arriving above get `hold: requested{topNo}` and
  `fx` emits `holdPosition{topNo}`: the driver scrolls down by the offset of the previously newest post (`res-topNo`)
  in the list, i.e. the height of what was inserted, so what the reader looks at does not move.
- Native scroll anchoring is off on pages that show the thread (`html:has([data-scroll-anchoring="manual"])`), so the
  compensation has exactly one owner (browser support for `overflow-anchor` differs; WebKit has been adding it recently).
- `jump` (the sticky "▲ 新着 N 件" button) scrolls to the top (smooth unless reduced motion) and focuses the newest
  post. Our smooth scroll moves up and our compensation moves down, so direction no longer tells the reader apart:
  reader input (wheel, touch, keys, pointer) dispatches `userScrolled`.
- The badge count is `lastNo - seenNo` while reading, 0 at the top (derived, not state).
- Focus: when the last older page removes "古いレスを読む", focus moves to the first newly shown post (the newest of
  that page), the post right below where the button was.
- quint: correct instance plus bugs `bugNoHold` (no compensation: `noShift` fails), `bugHoldAlways` (compensating at the
  top too hides the new post: `newestShownAtTop` fails), `bugLeaveWhileScrolling`, `bugIgnoreUserInput`, and the focus bugs;
  witnesses for reading, holding, jumping back, focusing an older page.

## Tests

- Table tests: `transition` × events, `fx`, `unreadCount`; cache helpers (desc merge, latest thread, older window).
- jsdom component test: order, older button at the bottom with `before=…&order=desc`, badge, focus.
- Real browser (`apps/web/vitest.browser.config.ts`, Chromium, with the Panda stylesheet): the post the reader looks at
  keeps its `getBoundingClientRect().top` across an arrival (also when `scrollY` is small), a reader at the top sees the
  new post, the badge is sticky and pressing it scrolls to the top.
- SSR loader test: the loader's request carries `tail=1&order=desc`.
