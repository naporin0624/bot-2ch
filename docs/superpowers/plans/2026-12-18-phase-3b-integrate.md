# Phase 3b integrate: merge the streams and fix the review findings

Branch `phase-3b` from main (be5e35b). Merge `phase-3b-ratelimit` → `phase-3b-route` → `phase-3b-lint` with `--no-ff`, then fix each review finding with Red → Green.

## Merge fallout

- `search-limit.test.ts` (ratelimit) builds `AppDeps` without the `renderPage` the route stream made required → add it.
- `realtime/index.ts` keeps an unused `Principal` import that `--deny-warnings` (lint stream) now rejects → drop it.

## reread (lint stream findings)

Decision: a transient failure is retried without a cap (the backoff already tops out at `RECONNECT_CAP_MS` = 30 s), so a moderator's
deletion is shown once an outage ends. Only a 404 gives the entry up: asking again can only 404 again.

1. spec `specs/stream-lifecycle.qnt` (module reread) first
   - `CAP_RETRIES` flips meaning: the correct instance does not cap; `rereadBugGiveUpAtCap` caps and violates `heardIsShownWhenSettled`.
   - Drop `droppedCap`, `boundedRetries`, `neverGaveUpAtCap`, `rereadBugNoCap`.
   - `deliverSignal` that creates a fresh entry removes the no from `droppedGone` (like `told404`), so the invariant covers a second re-read.
   - New witness `neverRetriedPastCap` (violated: retries go past the bug instance's cap) shows the correct instance keeps retrying.
2. domain `thread-stream.ts`
   - Red: a table test that fails a re-read N (= 8) times and expects it still `waiting` with `retries` N and a delay within `RECONNECT_CAP_MS`.
     Replaces the constant-only `MAX_REREAD_RETRIES` test.
   - Green: remove `MAX_REREAD_RETRIES` and the cap in `onRereadFailed`.
   - Refactor: `rereadGone` is the same transition as `reread` (drop the inflight entry), so it is folded into `reread`
     ("the read answered: 200 written to the cache, or 404 with nothing to show"). The driver's `reread` dep goes back to
     `Promise<void>`; the hook's 404 → settled mapping stays where it is (`use-thread-stream.ts`) and is what the tests pin.
3. `pnpm lint` must not depend on running typecheck first: `lint` regenerates the Worker types (`cf workers types`) before oxlint.
   Check: delete `apps/web/.cloudflare/` and run `pnpm lint` on its own.

## route (route stream findings)

- Red: `dispatchAPI` with a page path (`/news`) answers JSON 404 and does not render; Green: `dispatchAPIOf` answers non-API paths
  with the JSON 404 before `app.fetch`.
- Red/pin: `renderPage` throwing → JSON 500 `{error:'INTERNAL'}` and one log line (intended: the one app's onError).
- Pin: the routing table gets the matching API rows (`/api/boards/news` 200, `POST /mcp` answered by the MCP handler).
- `mutator.config.json` includes `apps/web/src/server/app.ts`, so the accepted root-mount mutants are live entries.

## ratelimit (ratelimit stream findings)

- MCP `search` tool spends the same `SEARCH_RATE_LIMITER` bucket as `/api/search` (`search:<principal>`).
  Red: a tool call over the limit answers `RATE_LIMITED` without searching, and the limiter sees `search:dev`.
  Green: `allowSearch(env, principal)` shared by the middleware and a `ToolContext.allowSearch`.
- README / SECURITY: the strength of the per-principal limit depends on the Access policy (any-email OTP mints principals; add the
  WAF IP rule then). Remove "the MCP search tool is not limited yet".
- Design spec §8.4: the write-byte limit is marked as not implemented (M2) instead of silently removed.
- Ratelimit plan: `Principal | undefined`, add the `admissionBugClientTag` row.
- roomTag SHA-256 for over-long keys: skipped (info-level; two principals sharing their first 253 characters share one room cap,
  which never makes it unlimited).
- Memory: "check Red for route wiring tests before implementing them".

## No quint spec for the route and search-limit fixes

The dispatcher guard and the MCP search limit are per-request decisions with no state or order, so they are table tests only.

## Mutator bookkeeping

The lint stream dropped main's accepts for the `onRereadEvent` / `onLive` / `onTerminated` never-defaults (keys `1igcdr1ym70`,
`18qtdfl37m3`, `uztqmddavy`) while their re-keyed copies went stale; they are accepted again with main's reason. A full run over
`thread-stream.ts` and `stream-driver.ts` checks it, since `--since main` does not reach code outside the diff.

## Gates

`pnpm lint` (zero warnings), `pnpm typecheck`, `pnpm test`, `pnpm test:workers`, `pnpm spec:typecheck`, `pnpm spec:run`,
`mutator --since main` (no unaccepted survivors), `pnpm smoke`, the `cf deploy --dry-run` from README/CI, `gitleaks git`,
`pnpm check:deployment-values`. Then fast-forward main, remove the stream worktrees and delete the merged branches with `-d`.
