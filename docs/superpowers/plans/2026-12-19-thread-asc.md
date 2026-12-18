# Thread page oldest first again (2ch order)

The user changed the earlier newest-first decision (`2026-12-19-order-limit.md`, "UI: newest-first thread view"):
the thread page shows posts **oldest first**, opening at >>1. The read API additions of feat/order-limit (order
asc|desc, `before` cursors, filters for MCP and REST) stay; only the thread page changes.

## What the reader sees

```
┌ header ─────────────────────────────────────────┐
│ スレタイ                          [最新へ ↓]     │  Button: loads the tail if needed, scrolls to the newest
└─────────────────────────────────────────────────┘
 1 … 50                     first page from >>1 (SSR, bounded: 50 posts)
 ┌ gap ──────────────────────────────────────────┐
 │ 51〜850 の 800 件は読み込んでいません          │  derived from the loaded nos and the thread's end
 │ [51〜100 を読む]  [801〜850 を読む]            │  forward (also automatic on scrolling down) / backward
 └───────────────────────────────────────────────┘
 851 … 900                  the tail (after 最新へ) and posts pulled since
 ─ end sentinel ─
             [▼ 新着 3 件]  sticky at the bottom, aria-live polite, jumps to the first unread and clears
```

- New posts (WS signal → pull `after=lastSeenNo`) append at the bottom. A reader at the end follows them (scroll to
  the end). A reader above keeps their place and the badge counts the arrivals.
- The badge jumps to the first unread post (smooth unless reduced motion) and focuses it; it clears.
- 最新へ: with the newest post loaded it scrolls to the end and focuses the newest post; otherwise it reads the tail
  (`tail=1&order=desc`, the feat/order-limit read) and then does that. The reader scrolling meanwhile cancels the jump.
- Gaps: at most one in practice (head grows forward, the tail and pulls grow at the end), but the code derives any
  number. Each gap marker has a forward and a backward button (2ch's 次100 / 前100). Forward also runs by itself, one
  page per approach, only when the reader scrolls down onto the marker: its top shows in the lower half of the viewport
  or the 600px band below it, and no jump of ours (最新へ, the badge) is running. One IntersectionObserver per marker
  for its lifetime, so a commit or a hold never reports the marker again. A failed automatic read does not retry by
  itself; the marker shows the failure and the buttons retry.

## Reads and cache (`features/thread/cache.ts`, `features/api/*`)

- `PostsWindow` gains `head` (no window: `after` from the start, ascending) and `after` gains an optional `until`.
  The SSR loader and the view share `threadPostsQueryOptions`, now a plain query whose data is the
  `InfiniteData<ThreadPosts>` shape (`pages` = range reads, merged by no) with the head page as the first page.
  TanStack's next/previous-page params cannot express "the gap between two loaded ranges", so range reads go through
  the paging automaton and `insertPage`, the same way the stream's pulls already go through `appendPosts`.
- `flattenPosts`: every loaded post once, ascending.
- The thread's end `S` is the head read's `postCount`, snapshotted on the first render (like `useInitialLastNo`).
  Every post after `S` comes from the stream (it starts pulling at `after=S`, not at the loaded max: otherwise its
  catch-up loop would drag in the whole thread). `end = max(S, lastLoadedNo)`.
- `threadItems(posts, end)`: posts and `{gap, from, to}` markers for every missing no in `1..end` (range reads return
  deleted posts too, so loaded nos are adjacent).
- `rangeWindow(request, posts, end)`: forward `after=from-1&until=to`; backward `before=to+1&order=desc` (the tail
  when the gap is trailing); latest = tail.
- `appendPosts` merges the pull into the page that holds the newest loaded post and refreshes `thread` on every page;
  `latestThread` takes the page with the highest `postCount`.
- Highlight budgets stay per page (`highlightAllowances` unchanged).

## Automata

### Follow (`features/thread/follow.ts`, `specs/thread-follow.qnt`) — reworked, not flagged

- `following{scroll: idle|requested|started, hold, residual, focus}`: at the end with the newest loaded.
  `postsArrived` → `scroll: requested` → `scrollToEnd`. A resize while idle holds the place (a post above growing must
  not push the end out of view); a layout change while our scroll runs re-aims it at the new end (a gap page passing
  by would otherwise make it land short; a hold would cancel the smooth scroll).
- `reading{seenNo, jump, hold, residual, autoRead, focus}`; `jump`: `idle | awaitingLatest{load: requested|issued} |
  requested{no} | started` (`started` ends on `scrollSettled` = `scrollend`, a reader scroll, or a drag up);
  `autoRead: none | requested{to}` (`gapApproached{to, fromBelow}` → fx `readForward`). Layout changes (posts arriving, gap pages inserted above, a post above resized) hold the
  place (`place.ts`, native anchoring off); `seenNo` starts at `S`, so the badge counts arrivals only.
- Events: `seesEnd`, `leftEnd{lastNo, up}`, `userScrolled{scroll|press}`, `postsArrived`, `layoutChanged`, `held`,
  `scrollSettled` (`scrollend`), `jumpUnread{no, lastNo}`, `jumpLatest{lastNo, loaded}`, `latestShown`, `latestFailed`,
  `gapRequested{from, to}`, `gapsShown{gaps}`, `gapFailed`, `gapApproached{to, fromBelow}`, `issued`.
- `fx`: `scrollToEnd`, `scrollToPost{no}`, `loadLatest`, `readForward{to}`, `holdPosition{residual}`, `focusPost{no}`.
- `latestShown` moves focus only when 最新へ was waiting (a pull that reaches the end after a trailing gap does not).
- Removed (newest-first only): `atTop`, `seesTop`/`leftTop`, `scrollToTop`, the Tab-keeps-badge logic (`movedBy`,
  `focus` input), `older*` events and `olderPageTop`/`olderWindow`.
- Focus: the badge → the first unread post; 最新へ → the newest post; a gap button whose gap closes → post `from`
  (where the marker was). Never on arrivals, never while the pressed button is still there.

### Paging (`features/thread/paging.ts`, `specs/thread-ranges.qnt`) — new

- `idle | loading{request, issued, queued} | failed{request}`; requests are intents (`forward{to}`, `backward{from}`,
  `latest`) turned into a window from the cache when the fetch runs, so a queued request never uses stale bounds.
- Single flight; a reader press while loading queues (latest wins over a gap read the reader no longer looks at:
  the newest press replaces the queued one); automatic requests are dropped while loading or failed.
- `fx`: `loading` + not issued → `fetch{request}`.

## quint

- `thread-follow.qnt` rewritten for oldest first: init with the head end below the thread's end, the reader above
  or at the end; actions: posts arrive, a post above resizes, gap pages insert above / below, scroll steps, the
  reader scrolls / presses / drags, badge, 最新へ (+ tail read), scrollend.
  - Invariants (`safety`): `noShift`, `followsAtEnd`, `followNotLost`, `landsAtEnd`, `autoReadsOnlyFromReader`,
    `staysAbove`, `unreadCountsArrivals`, `jumpLandsAfterTail`, `jumpNotCancelledByPress`, `followingHasNewest`,
    `holdRunsOnce`, `focusRunsOnce`, `latestRunsOnce`, `autoRunsOnce`, `focusOnlyWhenAsked`, `focusOnlyWhenButtonGone`.
  - Bugs: `bugNoHold`, `bugHoldArrivalsOnly`, `bugNoFollow`, `bugNoReaim`, `bugAutoAnytime`, `bugFollowAbove`,
    `bugSeenFromLoaded`, `bugJumpBeforeTail`, `bugLeaveWhileScrolling`, `bugIgnoreUserInput`, `bugPressCancelsJump`,
    `bugFocusOnArrival`, `bugFocusAnyLatest`, `bugFocusWhileGapLeft`.
  - Witnesses: `neverReadingUnread`, `neverHeld`, `neverFollowed`, `neverJumpedUnread`, `neverLatestAfterTail`,
    `neverAutoRead`, `neverFocusedGap`.
- `thread-ranges.qnt` (new): server posts grow; head read, forward / backward / tail reads, pulls from `S`.
  - Invariants (`safety`): `pullsAfterEnd`, `forwardStaysInGap`, `noAutoRetry`, `pressesServed`, `fetchRunsOnce`,
    `loadedCommitted`, `gapsExact`. (The shown list is ordered and duplicate-free by construction: `flattenPosts` keys
    by no and sorts.)
  - Bugs: `bugPullFromLoaded`, `bugUnboundedForward`, `bugAutoRetry`, `bugDropPress`.
  - Witnesses: `neverGapClosed`, `neverTailWithGap`, `neverQueued`.

## TDD steps (Red first, table tests)

1. spec first: both specs, `pnpm spec:typecheck && pnpm spec:run`.
2. `client.ts` windows (`head`, `after+until`), `queries.ts` (plain query, head window), loader test URL.
3. `cache.ts`: ascending flatten, `threadItems`, `rangeWindow`, `insertPage`, `appendPosts`, `latestThread`.
4. `paging.ts`: transition × events table, fx table.
5. `follow.ts`: transition × events table, fx table, `unreadCount`, `firstUnreadNo`, `readerInputOf`.
6. `thread-view` (jsdom): order, gap marker reads, 最新へ, badge, focus; `realtime-port` passes `S`.
7. Browser (`thread-view.browser.test.tsx`, Chromium + WebKit): the place holds when a gap page is inserted above
   and when a post above resizes; a reader at the end follows; the badge is sticky at the bottom and jumps to the
   first unread; 最新へ reads the tail and lands on the newest.
8. Playwright against the smoke stack (development build, `vite preview`) with a thread of 420+ posts at 1280 and
   390 px: order, auto read on wheel scrolling, 最新へ (only the tail read, the gap stays), follow at the end, badge,
   badge onto a pulled post below a trailing gap (no range reads), `>>N`, Tab to 最新へ.
9. Gates: lint, typecheck, test, test:workers, browser, spec, mutator `--since origin/main` (prune the accepted
   entries pinned to the replaced lines), smoke, build + `cf deploy --dry-run`, gitleaks,
   check:deployment-values, docs:tools --check.
