---
name: modeling-state-transitions
description: Use when writing or changing code with a lifecycle or state machine — create / start / connect / open / dispose / close / release, WebSocket connections and reconnects, Durable Object connection sets, handles that can go stale, async open/error/closed events. Also when a `disposed` / `started` / `closed` boolean, a counter next to a set, a `T | undefined` field only set in some phases, or `this.state = …` assignments spread across methods appear, when adding a new state or transition, or when writing the Quint spec for such code.
---

# Modeling state transitions

## Overview

> **Project rule (`.claude/rules/state-machines.md`) takes precedence over the
> examples below:** split the reducer into `transition(state, event) → state`
> and `fx(state) → Effect[]`. Effects are a function of the state alone; an
> effect that must run once is encoded in the state (e.g. `pull: 'pending' |
> 'done'`), not returned from the transition. Where the examples below return
> `{ next, effects }`, read them as `next = transition(…)` and
> `effects = fx(next)`.

State is a discriminated union. Transitions are a pure reducer, and effects
are returned as data. When the set of transitions keeps growing, each edge is
a defined transition in a routing array.

The goal is that the state diagram can be read straight from the code:

- **States** are the union variants.
- **Edges** are the reducer `case`s, or the rows of the routing array.
- **Side effects** are the `Effect` variants, and only the driver runs them.

Related skills:

- `precise-type-modeling` owns type shapes.
- `branching-modeled-state-with-switch` owns how a union is consumed.
- `prefix-match-processor` owns the first-match runner reused in layer 3.
- `checking-lifecycles-with-quint` owns the spec.

bot-2ch's two lifecycles (design spec §2.3) are the running examples:

- **Client:** `useThreadStream`'s connection phase
  (`connecting` / `open` / `backoff` / `closed`), with the catch-up pull
  (`after=lastSeenNo`) as an effect.
- **Server:** `RoomDO`'s connection set across WebSocket hibernation, with
  `accept` / `close` / `error` / `alarm` as events and `broadcast` as an
  effect.

## Layer 1 — the state's shape

1. Keep **one state field**: `#state` in a class, or `state` in a closure
   (or a `useReducer` in a hook). Its type is a union with a string-literal
   tag (`kind`, or `phase`).
2. **Each variant carries exactly the data that exists in that phase.** For
   example, the socket lives only in `open`, the retry attempt only in
   `backoff`. Only configuration that never changes stays outside the
   union.
3. **A sub-state is a variant, not a nullable field.** Write
   `{ kind: "closed" } | { kind: "failed"; error: Error }`, never
   `{ kind: "closed"; error: Error | undefined }`.
4. **Derive, don't duplicate.** For example, the number of viewers is
   `ctx.getWebSockets().length`. Do not keep a separate counter that has to
   agree with it.

**Hibernation changes what "the state" is.** A hibernating Durable Object
loses every in-memory field. In `RoomDO` the connection set is not a field at
all: it is `ctx.getWebSockets()`, and the one value worth keeping (`lastNo`)
lives in `ctx.storage`. The reducer still applies, but its input is rebuilt
on each event from what survives hibernation (`{ sockets, lastNo }`), and its
effects (`send`, `broadcast`, `storeLastNo`, `closeSocket`) are run against
`ctx`. Never hold a reducer-owned `#state` in a hibernating DO.

## Layer 2 — a pure reducer with effects as data

Write these four parts (client example, `useThreadStream`):

```ts
type Phase =
  | { readonly kind: "connecting"; readonly attempt: number }
  | { readonly kind: "open"; readonly socket: WebSocket }
  | { readonly kind: "backoff"; readonly attempt: number }
  | { readonly kind: "closed" };

type Event =
  | { readonly kind: "opened"; readonly socket: WebSocket; readonly lastSeenNo: number }
  | { readonly kind: "dropped"; readonly socket: WebSocket; readonly jitter: number }
  | { readonly kind: "retry" }
  | { readonly kind: "hidden" }
  | { readonly kind: "visible" };

type Effect =
  | { readonly kind: "connect" }
  | { readonly kind: "pull"; readonly afterNo: number } // catch-up: GET …/posts?after=lastSeenNo
  | { readonly kind: "scheduleRetry"; readonly delayMs: number }
  | { readonly kind: "closeSocket"; readonly socket: WebSocket };

type Step = { readonly next: Phase; readonly effects: readonly Effect[] };

// Pure: no I/O, no mutation, no clock, no Math.random. Inputs the reducer needs
// (lastSeenNo, the jitter sample) arrive on the event.
const reduce = (phase: Phase, event: Event): Step => {
  /* switch, see below */
};
```

`opened` returns `[{ kind: "pull", afterNo: event.lastSeenNo }]` (subscribe
first, pull after; §2.3). `dropped` from `open` goes to `backoff` with
exponential backoff and full jitter (base 500 ms, cap 30 s, `event.jitter`)
only when `event.socket === phase.socket`; a `dropped` from an older socket
keeps the state. `hidden` goes to `closed`, because the client does not
reconnect while hidden; a `retry` timer that fires after that hits the
explicit `closed + retry` no-op row.

The **driver** is the only impure part, and the only place that assigns the
state:

```ts
const runEffect = (effect: Effect): void => {
  switch (effect.kind) {
    case "connect":
      openSocket(); // later dispatches { kind: "opened", socket, lastSeenNo } or { kind: "dropped", socket, jitter: Math.random() }
      return;
    case "pull":
      void pullAfter(effect.afterNo);
      return;
    case "scheduleRetry":
      setTimeout(() => dispatch({ kind: "retry" }), effect.delayMs);
      return;
    case "closeSocket":
      effect.socket.close();
      return;
    default: {
      const _exhaustive: never = effect;
      throw new Error(`unhandled effect: ${JSON.stringify(_exhaustive)}`);
    }
  }
};

const dispatch = (event: Event): void => {
  const { next, effects } = reduce(state, event);
  state = next;
  for (const effect of effects) runEffect(effect);
};
```

The public entry points (WS callbacks, `visibilitychange`, `online`) only
build an `Event` and call `dispatch`. **No guard reads the state outside the
reducer.** An `if (state.kind !== "open") return` in a callback is a missing
edge. Put the check in the reducer instead.

**When an effect produces a value the state needs** (opening a socket),
split it into two steps:

1. The reducer returns an effect (`{ kind: "connect" }`).
2. The driver runs it and dispatches a follow-up event that carries the
   result (`{ kind: "opened"; socket }`).

The reducer then decides what that value means in the current state. If the
tab was hidden in between (`closed`), the late socket is closed immediately
(`closeSocket` effect).

Rules for the reducer:

- Build the next state with a new object (`{ ...phase, attempt: … }`).
  Never mutate a field in place.
- "The catch-up pull runs once per open" holds because only the
  `connecting → open` case returns `{ kind: "pull" }`. It does not depend on
  a guard flag.
- Write the `never` default inline: `const _exhaustive: never = x`. Do not add
  an `unreachable()` / `unhandled()` / `assertNever()` helper.
- Test the reducer as a table, `(phase, event) → { next, effects }`, with no
  mocks. Test the driver once, for the order it runs effects in.

The `RoomDO` side has the same shape with events `accept` / `message` /
`close` / `error` / `alarm` / `notify`: `notify` returns
`[{ kind: "storeLastNo" }, { kind: "broadcast", signal }]`; `accept` returns
`[{ kind: "send", socket, signal: { type: "posted", lastNo } }]`; `message`
(anything but ping) returns no effect; `alarm` flushes the batched board
signals. The driver maps each effect onto `ctx`.

## Layer 3 — defined transitions in a routing array (open/closed)

Keep the single-`switch` reducer while the edges are few and fixed. Switch to
routes when the state diagram keeps gaining edges, an edge needs several
lines, or edges are added by different features. This is the same threshold
as `prefix-match-processor`. After the switch:

- **Adding an edge** means writing one `defineTransition` and adding one row.
- **The reducer never changes.**

```ts
import { err, ok, type Result } from "neverthrow";

type Input = { readonly phase: Phase; readonly event: Event };

// The one interface every edge implements: the computation, not the behaviour.
interface Transition {
  run(input: Input): Result<Step, Input>;
}

type TransitionDefinition<From extends Phase["kind"], On extends Event["kind"]> = {
  readonly from: From;
  readonly on: On;
  // Narrowed: `phase` and `event` are already the matching variants.
  readonly to: (phase: Extract<Phase, { kind: From }>, event: Extract<Event, { kind: On }>) => Step;
};

const isFrom = <From extends Phase["kind"]>(phase: Phase, from: From): phase is Extract<Phase, { kind: From }> =>
  phase.kind === from;
const isOn = <On extends Event["kind"]>(event: Event, on: On): event is Extract<Event, { kind: On }> => event.kind === on;

export const defineTransition = <From extends Phase["kind"], On extends Event["kind"]>(
  definition: TransitionDefinition<From, On>,
): Transition => ({
  run(input) {
    const { phase, event } = input;
    if (!isFrom(phase, definition.from) || !isOn(event, definition.on)) return err(input);
    return ok(definition.to(phase, event));
  },
});
```

Each edge is a self-contained definition. The behaviour lives here, on the
definition side:

```ts
// transitions/backoff-on-drop.ts
export const backoffOnDrop = defineTransition({
  from: "open",
  on: "dropped",
  to: (phase, event) =>
    event.socket === phase.socket
      ? { next: { kind: "backoff", attempt: 0 }, effects: [{ kind: "scheduleRetry", delayMs: backoffDelay(0, event.jitter) }] }
      : { next: phase, effects: [] }, // a drop from an older socket changes nothing
});
```

The routing array is the state diagram, and it is the only place that lists
edges:

```ts
// transitions/index.ts is a module with logic, not a barrel
const TRANSITIONS = [openOnConnect, backoffOnDrop, retryFromBackoff, closeWhenHidden, ignoreLateOpenWhenClosed, ignoreRetryWhenClosed] as const;
const route = createRunner(TRANSITIONS);
```

`createRunner` is the first-match runner from `prefix-match-processor`.
Import it from the package's one shared runner module (create it in
`packages/domain` if none exists yet). Do not re-implement it as a local
`for` loop.

**Every legal pair is a row, including no-ops.** When an event may arrive
late and should change nothing (an `opened` after `hidden` closed the stream,
a second `dropped`), add an explicit edge that keeps the state (or closes the
late resource):
`defineTransition({ from: "closed", on: "dropped", to: (phase) => ({ next: phase, effects: [] }) })`.

In the driver, `.match` the route result exactly once. An unmatched pair is
always a bug, so throw a named error class. Never decide "ignorable" by the
event's kind in the driver. If you do, a forgotten edge (for example,
`dropped` while `backoff`) is silently dropped instead of failing a test.

Neverthrow stays internal: the driver is the single `.match` edge, the same
way a route or MCP tool handler is for services (`chaining-neverthrow-results`).

## Layer 4 — reading, identity and the spec

- **Display text** comes from `describe(state): string`, a `switch` on the
  state (e.g. the "reconnecting…" indicator). Never store a separate status
  string.
- **Stale handles** compare identity. A handle keeps the entry it was created
  for, and it acts only while `map.get(key) === entry`. It never acts by key
  alone. A socket's `onclose` from a previous connection must not drop the
  current one: the `dropped` event carries its socket, and the reducer
  compares it with `phase.socket`.
- **The Quint spec** (`specs/realtime-catchup.qnt`) uses the same names as the
  code:
  - one sum-type constructor per variant, for example
    `type Phase = Connecting(int) | Open | Backoff(int) | Closed`
  - one action per transition definition (or reducer arm), named after it; an
    or-pattern arm may stay one action
  - effects recorded as ghost state, so invariants such as "every `open` is
    followed by exactly one catch-up pull" can be stated directly

## Quick reference

| You are about to write | Write instead |
| --- | --- |
| a `disposed` / `started` / `closed` boolean | a variant (`{ kind: "open" } \| { kind: "closed" }`) |
| `#socket: WebSocket \| undefined` next to `#state` | `socket` inside the `open` variant |
| `{ kind: "closed"; error: Error \| undefined }` | a `closed` variant and a `failed { error }` variant |
| `state = …` inside several callbacks | `dispatch(event)`: `reduce` returns `{ next, effects }` |
| `fetch(…?after=…)` inside a transition `case` | return `{ kind: "pull", afterNo }` and let the driver run it |
| a connection `Set` or viewer counter as a DO field | `ctx.getWebSockets()`; persist only `lastNo` in `ctx.storage` |
| a new edge added to a growing `switch` | `defineTransition({ from, on, to })` plus one row in `TRANSITIONS` |
| a `unreachable(x)` / `assertNever(x)` helper | `const _exhaustive: never = x` inline |
| `if (state.kind !== "open") return` in a callback | an edge (or its absence → throw) in the reducer |
| storing an effect's return value (`socket = new WebSocket(…)`) | an effect, then a follow-up event carrying the value |
| a driver that ignores unmatched events by kind (`isLateEvent`) | an explicit no-op row for each legal late event; unmatched → throw |
| a local `for` loop over `TRANSITIONS` | the shared `createRunner` |
| a stored `status = "Connected"` | `describe(state)` |
| a stale socket's `onclose` resetting the stream | compare its socket to the current phase's socket first |

## Common mistakes

- **Making the union, then keeping the real data in sibling `| undefined`
  fields.** The tag stops determining what exists.
- **Running I/O inside the reducer "just this once".** After that, the reducer
  cannot be table-tested and its effects cannot be ordered.
- **Deciding inside a defined transition whether a later edge should run.**
  Each edge matches its own `from` and `on`, and nothing else. When more than
  one edge can match the same pair, order the rows most specific first.
- **A `Map<"from:on", fn>` instead of defined transitions.** A map cannot
  narrow `phase` / `event` for the `to` function, and it cannot carry guards.
