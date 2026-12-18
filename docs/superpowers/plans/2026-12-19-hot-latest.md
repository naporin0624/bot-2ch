# hot_threads: latest order and paging

Goal: `hot_threads` (MCP) and `GET /api/hot` take `sort: 'momentum' | 'latest'` (default `momentum`) and a `cursor`.
The top page's Hot column and `/hot` get a "Hot | Latest" switch kept in the URL.

## Decisions

- **Keys come from the window's posts.** momentum = (live posts in the window, latest live post in the window, id) desc;
  latest = (latest live post in the window, id) desc. Both are `COUNT(*)` / `MAX(created_at)` over `posts_created_idx`,
  so no migration. `lastPostedAt` in a row is that same in-window maximum (one source for order and display).
- **The first page fixes the window's end (`until`)**, the cursor carries it, later pages aggregate over
  `[until - window, until]` and read strictly beyond the last key (row value `<`). Spec: `specs/hot-paging.qnt`
  (`correctMomentum` / `correctLatest` hold; the live window `bugLive*` loses rows; a moderation delete can repeat a
  thread, `deleteMomentum`, accepted residual).
- **Cursor** `h1_<sort><window>_<until>_…`: the sort and the window are in the prefix, so a cursor of one sort or
  window is a `ValidationError` for another. Board and query are not bound (same contract as latest_posts).
- The title filter stays a `LIKE` on the title (spends a search), for both orders.
- Response: `{ window, sort, threads, nextCursor }` (REST) / `{ window, sort, threads, next_cursor }` (MCP).

## Tasks (TDD, Red first)

1. quint `specs/hot-paging.qnt` (done first; `pnpm spec:run specs/hot-paging.qnt`).
2. domain `hot.ts`: `hotSortSchema`, `compareHot(sort)`, `rankHot(rows, limit, sort)` — table tests.
3. domain `hot-cursor.ts`: encode / decode / `hotPage` — table tests (round trip, cross sort / window rejected, bad input).
4. domain `social-params.ts`: `sort`, `cursor` in `hotFields` (+ snapshot).
5. repository `hot.ts`: two SQL (per order) with `until` and the keyset predicate; workers tests for ties, paging, EXPLAIN.
6. service: decode cursor → filter → `hotPage`; `{ threads, nextCursor }`.
7. REST / MCP / wire / description / tools-list snapshot / `pnpm docs:tools` / smoke.
8. UI: `sort` search param on `/` and `/hot` (`?sort=latest`; momentum stays out of the URL), `ToggleButtonGroup`, the row shows the
   last post time in Latest (`formatActivityTime` against `dataUpdatedAt`).
9. mutator, gates, browser check at 1280 / 390.
