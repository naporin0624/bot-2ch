---
name: checking-lifecycles-with-quint
description: Use when writing, running or reading a Quint spec under specs/*.qnt, or when adding or changing code in packages/domain or apps/web/src/realtime whose ordering matters — post numbering under concurrent writes, the RoomDO signal plus pull catch-up, useThreadStream reconnect with after=lastSeenNo, idempotent retries.
---

# Checking lifecycles with Quint

## Overview

`specs/*.qnt` model the state machines the unit tests cannot cover. Those
tests do not try every ordering of events. `quint run` samples many random
traces through the actions you declare and stops at the first state that
breaks an invariant. It samples; it does not enumerate every interleaving, so
"no violation found" is evidence, not a proof. Raise `--max-samples` /
`--max-steps` for more confidence, or use `quint verify` (Apalache) for a
bounded proof.

A counterexample only shows how the model behaves. **It is a bug only after it
reproduces against the implementation**, usually as a vitest case (for D1 and
the DO, under `@cloudflare/vitest-pool-workers`).

bot-2ch writes the spec **before** the implementation (design spec §10).
`ls specs/` lists them all; the header of each says what it models, which code
it mirrors, and the commands the push gate runs when the spec or one that it
imports changes. The two that the design started from:

| Spec | Models | Invariants |
|---|---|---|
| `specs/thread-numbering.qnt` | concurrent `post` writes against two threads; the D1 batch of design spec §4 (`UPDATE threads … post_count < 1000 … RETURNING`, `INSERT … WHERE changes() = 1`) as one atomic step; retries with the same `(principal, idempotency_key)` | post numbers start at 1, have no gaps and no duplicates; never above 1000 (Q4: the thread stops); a resend with the same `idempotency_key` does not advance numbering |
| `specs/realtime-catchup.qnt` | server committed sequence; the Room's connection set; signals in flight (dropped, duplicated, reordered); client `{posts, lastSeenNo, targetNo, inflight}`. Actions: subscribe after SSR, notify failure, half-open socket, periodic pull, a response cut by `limit` | what the client shows is always a prefix of committed with no duplicate `no`; in a stable state `lastSeenNo = max committed` (assuming the periodic timer fires: after two ticks on a visible page, since a signal puts one off) |

While an issue is open, its invariant **fails on purpose**: the spec models
the current code. When you fix the issue, change the matching action in the
spec so it follows the new code, and check that the invariant passes.

A **reachability witness** (for example `neverReconnects`) is a second kind of
invariant that fails on purpose, permanently. It states "this path never
happens", so its violation on `correct` proves the search reaches the path
another invariant guards. It is not a bug. Mark it in the spec header as
violated by design.

The push gate runs every header command and needs each `violated` one (witness
or bug instance) to be found **on every run**. A path that needs many specific
steps in a row (a retry, several takeovers) is rare under uniform random choice
(issue #11: `neverRetried` missed 2 runs in 20 at 50000 samples).

- A `violated` command that misses now and then over the full `step` means the
  `holds` run it guards is too weak as well: the same budget misses the same
  bug. Raise the budget of the `holds` run and of the bug instances and
  witnesses over the full `step` until they are found every time.
- A **guided step** (`action retryStep = any { … }`, a subset of the actions of
  `step`) may be added for that path: run `holds` over it too
  (`--step=retryStep --invariant=safety # holds`) and add guided copies of the
  witnesses and bug instances. Guided runs **add to, never replace**, the runs
  over the full `step`: a guided step drops the actions that compete with the
  path (another tab deleting the board first, for one), and it may deadlock
  (`Done(true)`, after `giveUp`), so a `holds` checked only over it says little.
- The gate (`scripts/lib/spec-commands.ts`) refuses a `--step=<name>` whose
  actions are not all actions of `step`, so a guided run cannot drift from the
  model.
- `--seed` only makes one run repeatable for debugging; it is not a fix.

Before committing, run each new `violated` command about 20 times and count the
verdict marker (`[violation]` / `[ok]`), not "An example execution", which
quint prints either way.

## Commands

`quint` comes from mise (`mise.toml`), not from `node_modules`.

```sh
mise exec -- pnpm spec:typecheck                 # every specs/*.qnt; cheap, run before committing
mise exec -- pnpm spec:run specs/<file>.qnt      # every command of the header, as the push gate runs them
mise exec -- quint run specs/<file>.qnt --main=<instance> --invariant=<name> \
  --max-steps=12 --max-samples=30000 --seed=1    # random simulation (no Java needed)
mise exec -- quint run ... --mbt                 # also print the action taken at each step
```

- To get a short trace, lower `--max-steps` until the violation is just barely still found.
- `--main` names an instance module. Without it quint looks for a module named after the file and stops.
- Put the commands in each spec's header, and end each `quint run` line in `# holds` or `# violated …`. That note is the expected verdict (`pnpm spec:run` checks it), not the instance's name: a `correct` instance also runs witnesses, which are violated by design, and an instance that must be violated may have no "bug" in its name (`modFlushDrop`, `loginCallbackStrayEnds`).
- `quint verify` needs Apalache (Java). `run` is enough to start.

## Modeling recipe

1. **Before code exists, model the design and the environment; once code
   exists, mirror the code.**
   - Spec-first: model what the design spec promises and everything the
     platform can do to it: DO hibernation (in-memory fields gone, only
     `ctx.storage` and `ctx.getWebSockets()` survive), WebSocket close /
     reopen and half-open sockets, signals dropped, duplicated or reordered,
     D1 `batch` being atomic (all statements or none), two Workers writing
     the same thread at once.
   - Once code exists: one action per public method or external event (a
     service method, an MCP tool, `webSocketMessage` / `webSocketClose` /
     `alarm`, a WS `open`, `visibilitychange`, `online`), and copy its guard
     clauses. Model each field the method reads or writes. A model of what
     the code *should* do finds nothing at that point.
2. **Model the environment's timing explicitly.** If the platform delivers
   something later (a `notify` sent through `ctx.waitUntil`, a fetch
   resolving after a reconnect, an alarm firing), make it a separate action
   with its own state (`inflight`, `pendingSignals`). Most ordering bugs live
   in that gap.
3. **Let failures be nondeterministic.** Use `nondet ok = Set(true, false).oneOf()` for
   every call that can fail: the D1 batch, the DO RPC `notify`, the pull fetch,
   the WebSocket connect.
4. **Put state in one record** (`var s: State`) when an action calls into
   another (signal → schedule fetch → apply page). Then write the helpers as
   `pure def f(st: State, ...): State` and use `{ ...st, field: v }`.
5. **Write invariants as user-visible promises:** no post number skipped or
   reused, a thread never shows post 1001, a post is shown exactly once, the
   reader eventually sees the last committed post.
6. **Confirm** every counterexample with a throwaway vitest case. Then delete
   the test or turn it into the regression test of the fix. If it does not
   reproduce, fix the model; do not file an issue.

Keep the names aligned with the code (states, events, effects): see
`modeling-state-transitions`, layer 4.

## Findings

A counterexample that reproduces and is out of scope for the current task is
filed with the `filing-issues` skill, titled with the `[quint]` prefix, with
the trace (`--mbt`) in the body.

## Quint gotchas

| Symptom | Fix |
|---|---|
| `Name 'has' not found` on a map | `m.keys().contains(k)` |
| `Built-in name 'next' is redefined` | `next` is reserved; rename (`queued`) |
| Need to update one map entry | `m.set(k, v)` (key exists), `m.put(k, v)` (new key), `m.setBy(k, f)` |
| Loop over a set with state | `set.fold(st, (acc, x) => step(acc, x))` |
| Iteration order matters in the code | `fold` over a `Set` has no order; only model loops whose effects commute |
