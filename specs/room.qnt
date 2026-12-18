// -*- mode: Bluespec; -*-
/**
 * Room Durable Object (design spec §2.3; apps/web/src/realtime/room.ts).
 *
 * The DO hibernates, so it keeps no state in fields: each handler rebuilds the state from ctx.storage and
 * ctx.getWebSockets(), runs one transition, runs fx once when the state changed, and drops the state. Handlers are
 * atomic (the DO's input gate holds other events while storage is awaited), so each action below is one handler.
 *
 * module threadRoom mirrors packages/domain/src/room.ts 1:1:
 *   RoomState variants Idle / Greeting / Broadcasting / Closing   <-> RoomState kinds
 *   transition() / fx()                                            <-> transition() / fx()
 *   handle()                                                       <-> the DO driver: restoreRoom(stored), transition, fx if changed
 *   actions accept / message / close / deliverNotify               <-> fetch (upgrade) / webSocketMessage / webSocketClose / notify RPC
 * Notifies are sent through waitUntil and retried by the runtime: in flight they are delivered in any order,
 * duplicated (a retry after the DO already ran it) or dropped (final failure; the client's periodic pull recovers).
 * A client can send any frame; only ping is answered by the auto-response, which never reaches the handler.
 *
 * module boardBatch is the board room's batching (apps/web/src/server/services/realtime/board-batch.ts):
 *   BState variants BIdle / BQueued / BFlushing  <-> BoardBatchState kinds idle / queued / flushing
 *   bTransition() / bFx()                        <-> transition() / fx()
 *   actions deliverNotify / fireAlarm            <-> notify RPC with a board change / alarm()
 * Pending changes and whether the runtime alarm is set are read from storage on every event. A change is the
 * thread's postCount (its version); the batch keeps the larger one per thread, and so does the client's cache.
 * Opening a socket refetches the list (view = latest). Notify failure is left out here (see threadRoom and
 * realtime-catchup.qnt: the periodic pull recovers it).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/room.qnt
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=safety --max-samples 10000 --max-steps 30          # holds
 *   mise exec -- quint run specs/room.qnt --main=threadBugStoreLatest --invariant=storedIsMaxDelivered --max-samples 10000    # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=threadBugRelay --invariant=seenWithinCommitted --max-samples 10000           # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=threadBugNoHello --invariant=everySocketKnowsStored --max-samples 10000      # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=neverBroadcast --max-samples 10000                 # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=neverHello --max-samples 10000                     # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=neverStaleNotify --max-samples 10000               # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=safety --max-samples 10000 --max-steps 30           # holds
 *   mise exec -- quint run specs/room.qnt --main=boardBugPendingInMemory --invariant=caughtUpWhenQuiet --max-samples 10000    # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=boardBugClientReplaces --invariant=viewMonotone --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=neverFlush --max-samples 10000                      # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=neverMergedBatch --max-samples 10000                # violated by design (witness)
 */
module threadRoom {
  /** false models notify storing the event's lastNo instead of the max (a late retry rolls the room back). */
  const STORE_MAX: bool
  /** true models durabcast's default webSocketMessage: a client frame is relayed to the room. */
  const RELAY: bool
  /** false models accept without the hello {type:"posted", lastNo}. */
  const HELLO: bool

  pure val MAX_COMMITS = 4
  pure val MAX_SOCKETS = 4
  pure val INTERNAL_ERROR = 1011

  type RoomState =
    | Idle(int)
    | Greeting({ lastNo: int, socket: int })
    | Broadcasting(int)
    | Closing({ lastNo: int, socket: int, code: int })
  type RoomEvent = Accept(int) | Message({ socket: int, lastNo: int }) | Closed({ socket: int, code: int }) | Errored(int) | Notify(int)
  type RoomEffect = Send({ socket: int, lastNo: int }) | Broadcast(int) | StoreLastNo(int) | CloseSocket(int)

  pure def max(a: int, b: int): int = if (a > b) a else b

  // --- transition() ---
  pure def onIdle(lastNo: int, e: RoomEvent): RoomState = match e {
    | Accept(s) => Greeting({ lastNo: lastNo, socket: s })
    | Message(m) => if (RELAY) Broadcasting(m.lastNo) else Idle(lastNo)
    | Closed(c) => Closing({ lastNo: lastNo, socket: c.socket, code: c.code })
    | Errored(s) => Closing({ lastNo: lastNo, socket: s, code: INTERNAL_ERROR })
    | Notify(n) =>
      if (STORE_MAX) { if (n > lastNo) Broadcasting(n) else Idle(lastNo) }
      else { if (n != lastNo) Broadcasting(n) else Idle(lastNo) }
  }

  /** A rebuilt state handles one event; every later event is a no-op. */
  pure def transition(st: RoomState, e: RoomEvent): RoomState = match st {
    | Idle(n) => onIdle(n, e)
    | _ => st
  }

  // --- fx() ---
  pure def fx(st: RoomState): List[RoomEffect] = match st {
    | Idle(_) => []
    | Greeting(g) => if (HELLO and g.lastNo > 0) [Send({ socket: g.socket, lastNo: g.lastNo })] else []
    | Broadcasting(n) => [StoreLastNo(n), Broadcast(n)]
    | Closing(c) => [CloseSocket(c.socket)]
  }

  /** Signals already received by each socket's client (it keeps the max: targetNo in thread-stream.ts). */
  var committed: int
  var stored: int
  var sockets: Set[int]
  var seen: int -> int
  var inflight: Set[int]
  var nextSock: int
  /** Ghost: the largest lastNo a real notify delivered. */
  var maxDelivered: int
  var sawBroadcast: bool
  var sawHello: bool
  var sawStaleNotify: bool

  pure def receive(seen: int -> int, s: int, n: int): int -> int = seen.set(s, max(seen.get(s), n))

  /** Runs the effects against the environment. */
  type RoomEnv = { stored: int, sockets: Set[int], seen: int -> int }

  pure def runEffects(effects: List[RoomEffect], st: RoomEnv): RoomEnv =
    effects.foldl(st, (acc, eff) => match eff {
      | Send(x) => { ...acc, seen: if (acc.sockets.contains(x.socket)) receive(acc.seen, x.socket, x.lastNo) else acc.seen }
      | Broadcast(n) => { ...acc, seen: acc.sockets.fold(acc.seen, (m, s) => receive(m, s, n)) }
      | StoreLastNo(n) => { ...acc, stored: n }
      | CloseSocket(s) => { ...acc, sockets: acc.sockets.exclude(Set(s)) }
    })

  /** The DO driver: rebuild from storage, one transition, fx when the state changed. */
  action handle(e: RoomEvent, socketsBefore: Set[int], seenBefore: int -> int): bool = {
    val before = Idle(stored)
    val after = transition(before, e)
    val effects = if (after == before) [] else fx(after)
    val env = runEffects(effects, { stored: stored, sockets: socketsBefore, seen: seenBefore })
    all {
      stored' = env.stored,
      sockets' = env.sockets,
      seen' = env.seen,
      sawBroadcast' = (sawBroadcast or effects.select(x => match x { | Broadcast(_) => true | _ => false }).length() > 0),
      sawHello' = (sawHello or effects.select(x => match x { | Send(_) => true | _ => false }).length() > 0),
    }
  }

  action init = all {
    committed' = 0,
    stored' = 0,
    sockets' = Set(),
    seen' = Map(),
    inflight' = Set(),
    nextSock' = 1,
    maxDelivered' = 0,
    sawBroadcast' = false,
    sawHello' = false,
    sawStaleNotify' = false,
  }

  action commit = all {
    committed < MAX_COMMITS,
    committed' = committed + 1,
    inflight' = inflight.union(Set(committed + 1)),
    stored' = stored, sockets' = sockets, seen' = seen, nextSock' = nextSock, maxDelivered' = maxDelivered,
    sawBroadcast' = sawBroadcast, sawHello' = sawHello, sawStaleNotify' = sawStaleNotify,
  }

  /** A notify reaches the DO; a duplicate (runtime retry after it already ran) stays in flight. */
  action deliverNotify = {
    nondet n = inflight.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      handle(Notify(n), sockets, seen),
      inflight' = if (keep) inflight else inflight.exclude(Set(n)),
      committed' = committed, nextSock' = nextSock,
      maxDelivered' = max(maxDelivered, n),
      sawStaleNotify' = (sawStaleNotify or n <= stored),
    }
  }

  /** The runtime gave up on a notify. */
  action dropNotify = {
    nondet n = inflight.oneOf()
    all {
      inflight' = inflight.exclude(Set(n)),
      committed' = committed, stored' = stored, sockets' = sockets, seen' = seen, nextSock' = nextSock, maxDelivered' = maxDelivered,
      sawBroadcast' = sawBroadcast, sawHello' = sawHello, sawStaleNotify' = sawStaleNotify,
    }
  }

  /** fetch: acceptWebSocket, then the accept event. */
  action accept = all {
    nextSock <= MAX_SOCKETS,
    handle(Accept(nextSock), sockets.union(Set(nextSock)), seen.put(nextSock, 0)),
    nextSock' = nextSock + 1,
    committed' = committed, inflight' = inflight, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
  }

  /** A client frame other than ping, carrying a forged lastNo. */
  action message = {
    nondet s = sockets.oneOf()
    nondet forged = 1.to(MAX_COMMITS + 2).oneOf()
    all {
      sockets.size() > 0,
      handle(Message({ socket: s, lastNo: forged }), sockets, seen),
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
    }
  }

  action close = {
    nondet s = sockets.oneOf()
    nondet code = Set(1000, 1006, 4001).oneOf()
    all {
      sockets.size() > 0,
      handle(Closed({ socket: s, code: code }), sockets, seen),
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
    }
  }

  action errored = {
    nondet s = sockets.oneOf()
    all {
      sockets.size() > 0,
      handle(Errored(s), sockets, seen),
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
    }
  }

  action step = any { commit, deliverNotify, dropNotify, accept, message, close, errored }

  // --- invariants ---
  /** The stored hint only moves forward: a late or duplicated notify never rolls it back. */
  val storedIsMaxDelivered = stored == maxDelivered
  val storedWithinCommitted = stored <= committed
  /** Clients never hear a lastNo that was not committed (client frames are not relayed). */
  val seenWithinCommitted = sockets.forall(s => seen.get(s) <= committed)
  /** Every connected socket knows the stored lastNo: by the hello when it joined late, by the broadcast otherwise. */
  val everySocketKnowsStored = sockets.forall(s => seen.get(s) >= stored)
  val safety = storedIsMaxDelivered and storedWithinCommitted and seenWithinCommitted and everySocketKnowsStored

  // --- reachability witnesses (violated by design) ---
  val neverBroadcast = not(sawBroadcast)
  val neverHello = not(sawHello)
  val neverStaleNotify = not(sawStaleNotify)
}

module boardBatch {
  /** true models a driver that keeps the pending batch in a field: hibernation drops it. */
  const PENDING_IN_MEMORY: bool
  /** true models a client cache that replaces a row with whatever arrives (no max postCount). */
  const CLIENT_REPLACES: bool

  pure val THREADS = Set(1, 2)
  pure val MAX_VERSION = 3
  pure val MAX_SOCKETS = 3

  type Alarm = AlarmUnset | AlarmSet
  type BState = BIdle({ pending: int -> int, alarm: Alarm }) | BQueued({ pending: int -> int, alarm: Alarm }) | BFlushing(int -> int)
  type BEvent = BNotify({ thread: int, version: int }) | BAlarm
  type BEffect = StorePending(int -> int) | SetAlarm | ClearPending | BroadcastBatch(int -> int)

  pure def max(a: int, b: int): int = if (a > b) a else b

  /** Keeps the larger version per thread (idempotent, commutative). */
  pure def merge(pending: int -> int, t: int, v: int): int -> int =
    if (pending.keys().contains(t)) pending.set(t, max(pending.get(t), v)) else pending.put(t, v)

  // --- transition() ---
  pure def bTransition(st: BState, e: BEvent): BState = match st {
    | BIdle(i) => match e {
      | BNotify(c) =>
        val merged = merge(i.pending, c.thread, c.version)
        if (merged == i.pending and i.alarm == AlarmSet) st else BQueued({ pending: merged, alarm: i.alarm })
      | BAlarm => if (i.pending.keys().size() > 0) BFlushing(i.pending) else st
    }
    | _ => st
  }

  // --- fx() ---
  pure def bFx(st: BState): List[BEffect] = match st {
    | BIdle(_) => []
    | BQueued(q) => if (q.alarm == AlarmUnset) [StorePending(q.pending), SetAlarm] else [StorePending(q.pending)]
    | BFlushing(b) => [ClearPending, BroadcastBatch(b)]
  }

  var latest: int -> int
  var inflight: Set[{ thread: int, version: int }]
  var pending: int -> int
  var alarm: Alarm
  var sockets: Set[int]
  var views: int -> (int -> int)
  var nextSock: int
  var sawFlush: bool
  var sawMerged: bool
  var sawRegress: bool

  pure def applyBatch(view: int -> int, batch: int -> int): int -> int =
    batch.keys().fold(view, (acc, t) => acc.set(t, if (CLIENT_REPLACES) batch.get(t) else max(acc.get(t), batch.get(t))))

  /** The client's row for some thread went back to an older version. */
  pure def regresses(view: int -> int, batch: int -> int): bool = batch.keys().exists(t => applyBatch(view, batch).get(t) < view.get(t))

  pure def flushViews(vs: int -> (int -> int), socks: Set[int], batch: int -> int): int -> (int -> int) = socks.mapBy(x => applyBatch(vs.get(x), batch))

  pure def anyRegress(vs: int -> (int -> int), socks: Set[int], batch: int -> int): bool = socks.exists(x => regresses(vs.get(x), batch))

  /** The DO driver: rebuild from storage (pending) and the runtime alarm, one transition, fx when changed. */
  action handle(e: BEvent, alarmBefore: Alarm): bool = {
    val before = BIdle({ pending: pending, alarm: alarmBefore })
    val after = bTransition(before, e)
    val effects = if (after == before) [] else bFx(after)
    val flushed = effects.foldl(Map(), (acc, eff) => match eff { | BroadcastBatch(b) => b | _ => acc })
    val isFlush = flushed.keys().size() > 0
    all {
      pending' = effects.foldl(pending, (acc, eff) => match eff { | StorePending(p) => p | ClearPending => Map() | _ => acc }),
      alarm' = effects.foldl(alarmBefore, (acc, eff) => match eff { | SetAlarm => AlarmSet | _ => acc }),
      views' = if (isFlush) flushViews(views, sockets, flushed) else views,
      sawFlush' = (sawFlush or isFlush),
      sawMerged' = (sawMerged or flushed.keys().size() > 1),
      sawRegress' = (sawRegress or (isFlush and anyRegress(views, sockets, flushed))),
    }
  }

  pure val NONE = THREADS.mapBy(_ => 0)

  action init = all {
    latest' = NONE,
    inflight' = Set(),
    pending' = Map(),
    alarm' = AlarmUnset,
    sockets' = Set(),
    views' = Map(),
    nextSock' = 1,
    sawFlush' = false,
    sawMerged' = false,
    sawRegress' = false,
  }

  /** create_thread / post commits a new version and sends notify through waitUntil. */
  action commit = {
    nondet t = THREADS.oneOf()
    all {
      latest.get(t) < MAX_VERSION,
      latest' = latest.set(t, latest.get(t) + 1),
      inflight' = inflight.union(Set({ thread: t, version: latest.get(t) + 1 })),
      pending' = pending, alarm' = alarm, sockets' = sockets, views' = views, nextSock' = nextSock,
      sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
    }
  }

  /** A notify reaches the DO, in any order; a runtime retry can deliver it again. */
  action deliverNotify = {
    nondet c = inflight.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      inflight.size() > 0,
      handle(BNotify(c), alarm),
      inflight' = if (keep) inflight else inflight.exclude(Set(c)),
      latest' = latest, sockets' = sockets, nextSock' = nextSock,
    }
  }

  /** The runtime fires the alarm (it unsets itself before alarm() runs). */
  action fireAlarm = all {
    alarm == AlarmSet,
    handle(BAlarm, AlarmUnset),
    latest' = latest, inflight' = inflight, sockets' = sockets, nextSock' = nextSock,
  }

  /** Eviction after hibernation: fields are gone; storage and the runtime alarm stay. */
  action hibernate = all {
    pending' = if (PENDING_IN_MEMORY) Map() else pending,
    latest' = latest, inflight' = inflight, alarm' = alarm, sockets' = sockets, views' = views, nextSock' = nextSock,
    sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
  }

  /** A browser opens the board: the open triggers a list refetch, so its view starts at latest. */
  action connect = all {
    nextSock <= MAX_SOCKETS,
    sockets' = sockets.union(Set(nextSock)),
    views' = views.put(nextSock, latest),
    nextSock' = nextSock + 1,
    latest' = latest, inflight' = inflight, pending' = pending, alarm' = alarm,
    sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
  }

  action step = any { commit, deliverNotify, fireAlarm, hibernate, connect }

  // --- invariants ---
  /** A pending batch always has an alarm that will flush it. */
  val noStrandedBatch = pending.keys().size() > 0 implies alarm == AlarmSet
  val viewWithinLatest = sockets.forall(s => THREADS.forall(t => views.get(s).get(t) <= latest.get(t)))
  /** A row never goes back to an older version, even when a late retry is flushed after a newer one. */
  val viewMonotone = not(sawRegress)
  /** Once every notify is delivered and flushed, every open board shows the latest version of every thread. */
  val caughtUpWhenQuiet = (inflight.size() == 0 and pending.keys().size() == 0 and alarm == AlarmUnset) implies sockets.forall(s => views.get(s) == latest)
  val safety = noStrandedBatch and viewWithinLatest and viewMonotone and caughtUpWhenQuiet

  // --- reachability witnesses (violated by design) ---
  val neverFlush = not(sawFlush)
  val neverMergedBatch = not(sawMerged)
}

module threadCorrect {
  import threadRoom(STORE_MAX = true, RELAY = false, HELLO = true).*
}

module threadBugStoreLatest {
  import threadRoom(STORE_MAX = false, RELAY = false, HELLO = true).*
}

module threadBugRelay {
  import threadRoom(STORE_MAX = true, RELAY = true, HELLO = true).*
}

module threadBugNoHello {
  import threadRoom(STORE_MAX = true, RELAY = false, HELLO = false).*
}

module boardCorrect {
  import boardBatch(PENDING_IN_MEMORY = false, CLIENT_REPLACES = false).*
}

module boardBugPendingInMemory {
  import boardBatch(PENDING_IN_MEMORY = true, CLIENT_REPLACES = false).*
}

module boardBugClientReplaces {
  import boardBatch(PENDING_IN_MEMORY = false, CLIENT_REPLACES = true).*
}
