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
 *   deliverDeleted                                                 <-> notify RPC with a deletion: relayed as {type:"deleted", no} and
 *                                                                      never stored (a deletion is no lastNo; the client re-reads the post)
 * Notifies are sent through waitUntil and retried by the runtime: in flight they are delivered in any order,
 * duplicated (a retry after the DO already ran it) or dropped (final failure; the client's periodic pull recovers).
 * A client can send any frame. Ping is answered by the auto-response and normally never reaches the handler; if it
 * does, it is ignored. Any other frame breaks the protocol (clients only listen), so the room closes that socket
 * with 1008 (policy violation).
 *
 * module boardBatch is the board room's batching (apps/web/src/server/services/realtime/board-batch.ts):
 *   BState variants BIdle / BQueued / BFlushing / BAnnouncing  <-> BoardBatchState kinds idle / queued / flushing / announcing
 *   bTransition() / bFx()                        <-> transition() / fx()
 *   actions deliverNotify / fireAlarm            <-> notify RPC with a board change / alarm()
 *   actions deleteBoard / deliverBoardDeleted     <-> delete_board / notify RPC {kind:"boardDeleted"}: broadcast at once,
 *                                                     neither batched nor stored (it only asks the pages to pull the board)
 * Pending changes and whether the runtime alarm is set are read from storage on every event. A change is the
 * thread's postCount (its version); the batch keeps the larger one per thread, and so does the client's cache.
 * Opening a socket refetches the list (view = latest). Notify failure is left out here (see threadRoom and
 * realtime-catchup.qnt: the periodic pull recovers it). A deletion is the version DELETED: the client drops the
 * row and forgets it, so the room keeps a stored tombstone per deleted thread (never cleared by a flush) and
 * ignores any later upsert of it; without that a retried upsert brings the row back.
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
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=neverPolicyClose --max-samples 10000               # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=threadBugStoreDeleted --invariant=storedIsMaxDelivered --max-samples 10000   # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=threadCorrect --invariant=neverRelayed --max-samples 10000                   # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=safety --max-samples 10000 --max-steps 30           # holds
 *   mise exec -- quint run specs/room.qnt --main=boardBugPendingInMemory --invariant=caughtUpWhenQuiet --max-samples 10000    # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=boardBugClientReplaces --invariant=viewMonotone --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=boardBugNoTombstone --invariant=deletedStaysDeleted --max-samples 10000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=neverFlush --max-samples 10000                      # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=neverMergedBatch --max-samples 10000                # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=neverIgnoredStale --max-samples 10000 --max-steps 30  # violated by design (witness)
 *   mise exec -- quint run specs/room.qnt --main=boardCorrect --invariant=neverAnnouncedGone --max-samples 10000                # violated by design (witness)
 */
module threadRoom {
  /** false models notify storing the event's lastNo instead of the max (a late retry rolls the room back). */
  const STORE_MAX: bool
  /** true models durabcast's default webSocketMessage: a client frame is relayed to the room. */
  const RELAY: bool
  /** false models accept without the hello {type:"posted", lastNo}. */
  const HELLO: bool
  /** true models a deletion notify that stores its post no as the room's lastNo. */
  const STORE_DELETED: bool

  pure val MAX_COMMITS = 4
  pure val MAX_SOCKETS = 4
  pure val INTERNAL_ERROR = 1011
  pure val POLICY_VIOLATION = 1008

  type RoomState =
    | Idle(int)
    | Greeting({ lastNo: int, socket: int })
    | Broadcasting(int)
    | Closing({ lastNo: int, socket: int, code: int })
    | Relaying({ lastNo: int, no: int })
  /** A client frame as the DO sees it: the ping text, or anything else. */
  type Frame = Ping | Other
  type RoomEvent = Accept(int) | Message({ socket: int, lastNo: int, frame: Frame }) | Closed({ socket: int, code: int }) | Errored(int) | Notify(int) | NotifyDeleted(int)
  type RoomEffect = Send({ socket: int, lastNo: int }) | Broadcast(int) | StoreLastNo(int) | CloseSocket({ socket: int, code: int }) | BroadcastDeleted(int)

  pure def max(a: int, b: int): int = if (a > b) a else b

  // --- transition() ---
  pure def onIdle(lastNo: int, e: RoomEvent): RoomState = match e {
    | Accept(s) => Greeting({ lastNo: lastNo, socket: s })
    | Message(m) =>
      if (RELAY) Broadcasting(m.lastNo)
      else match m.frame {
        | Ping => Idle(lastNo)
        | Other => Closing({ lastNo: lastNo, socket: m.socket, code: POLICY_VIOLATION })
      }
    | Closed(c) => Closing({ lastNo: lastNo, socket: c.socket, code: c.code })
    | Errored(s) => Closing({ lastNo: lastNo, socket: s, code: INTERNAL_ERROR })
    | Notify(n) =>
      if (STORE_MAX) { if (n > lastNo) Broadcasting(n) else Idle(lastNo) }
      else { if (n != lastNo) Broadcasting(n) else Idle(lastNo) }
    | NotifyDeleted(no) => Relaying({ lastNo: lastNo, no: no })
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
    | Closing(c) => [CloseSocket({ socket: c.socket, code: c.code })]
    | Relaying(r) => if (STORE_DELETED) [StoreLastNo(r.no), BroadcastDeleted(r.no)] else [BroadcastDeleted(r.no)]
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
  var sawPolicyClose: bool
  var sawStaleNotify: bool
  /** Posts deleted so far, deletion notifies in flight, and the deletions each socket heard. */
  var deleted: Set[int]
  var deletedInflight: Set[int]
  var heardDeleted: int -> Set[int]
  var sawRelay: bool

  pure def receive(seen: int -> int, s: int, n: int): int -> int = seen.set(s, max(seen.get(s), n))

  /** Runs the effects against the environment. */
  type RoomEnv = { stored: int, sockets: Set[int], seen: int -> int, heard: int -> Set[int] }

  pure def runEffects(effects: List[RoomEffect], st: RoomEnv): RoomEnv =
    effects.foldl(st, (acc, eff) => match eff {
      | Send(x) => { ...acc, seen: if (acc.sockets.contains(x.socket)) receive(acc.seen, x.socket, x.lastNo) else acc.seen }
      | Broadcast(n) => { ...acc, seen: acc.sockets.fold(acc.seen, (m, s) => receive(m, s, n)) }
      | StoreLastNo(n) => { ...acc, stored: n }
      | CloseSocket(c) => { ...acc, sockets: acc.sockets.exclude(Set(c.socket)) }
      | BroadcastDeleted(no) => { ...acc, heard: acc.sockets.fold(acc.heard, (m, s) => m.set(s, m.get(s).union(Set(no)))) }
    })

  /** The DO driver: rebuild from storage, one transition, fx when the state changed. */
  action handle(e: RoomEvent, socketsBefore: Set[int], seenBefore: int -> int): bool = {
    val before = Idle(stored)
    val after = transition(before, e)
    val effects = if (after == before) [] else fx(after)
    val heardBefore = socketsBefore.mapBy(s => if (heardDeleted.keys().contains(s)) heardDeleted.get(s) else Set())
    val env = runEffects(effects, { stored: stored, sockets: socketsBefore, seen: seenBefore, heard: heardBefore })
    all {
      stored' = env.stored,
      sockets' = env.sockets,
      seen' = env.seen,
      heardDeleted' = env.heard,
      sawRelay' = (sawRelay or effects.select(x => match x { | BroadcastDeleted(_) => true | _ => false }).length() > 0),
      sawBroadcast' = (sawBroadcast or effects.select(x => match x { | Broadcast(_) => true | _ => false }).length() > 0),
      sawHello' = (sawHello or effects.select(x => match x { | Send(_) => true | _ => false }).length() > 0),
      sawPolicyClose' = (sawPolicyClose or effects.select(x => match x { | CloseSocket(c) => c.code == POLICY_VIOLATION | _ => false }).length() > 0),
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
    sawPolicyClose' = false,
    sawStaleNotify' = false,
    deleted' = Set(),
    deletedInflight' = Set(),
    heardDeleted' = Map(),
    sawRelay' = false,
  }

  action keepDeletions = all { deleted' = deleted, deletedInflight' = deletedInflight }

  action commit = all {
    committed < MAX_COMMITS,
    committed' = committed + 1,
    inflight' = inflight.union(Set(committed + 1)),
    stored' = stored, sockets' = sockets, seen' = seen, nextSock' = nextSock, maxDelivered' = maxDelivered,
    sawBroadcast' = sawBroadcast, sawHello' = sawHello, sawPolicyClose' = sawPolicyClose, sawStaleNotify' = sawStaleNotify,
    keepDeletions, heardDeleted' = heardDeleted, sawRelay' = sawRelay,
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
      keepDeletions,
    }
  }

  /** The runtime gave up on a notify. */
  action dropNotify = {
    nondet n = inflight.oneOf()
    all {
      inflight' = inflight.exclude(Set(n)),
      committed' = committed, stored' = stored, sockets' = sockets, seen' = seen, nextSock' = nextSock, maxDelivered' = maxDelivered,
      sawBroadcast' = sawBroadcast, sawHello' = sawHello, sawPolicyClose' = sawPolicyClose, sawStaleNotify' = sawStaleNotify,
      keepDeletions, heardDeleted' = heardDeleted, sawRelay' = sawRelay,
    }
  }

  /** fetch: acceptWebSocket, then the accept event. */
  action accept = all {
    nextSock <= MAX_SOCKETS,
    handle(Accept(nextSock), sockets.union(Set(nextSock)), seen.put(nextSock, 0)),
    nextSock' = nextSock + 1,
    committed' = committed, inflight' = inflight, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
    keepDeletions,
  }

  /** A client frame reaching the handler: a stray ping, or anything else (e.g. a forged lastNo). */
  action message = {
    nondet s = sockets.oneOf()
    nondet forged = 1.to(MAX_COMMITS + 2).oneOf()
    nondet frame = Set(Ping, Other).oneOf()
    all {
      sockets.size() > 0,
      handle(Message({ socket: s, lastNo: forged, frame: frame }), sockets, seen),
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
      keepDeletions,
    }
  }

  action close = {
    nondet s = sockets.oneOf()
    nondet code = Set(1000, 1006, 4001).oneOf()
    all {
      sockets.size() > 0,
      handle(Closed({ socket: s, code: code }), sockets, seen),
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
      keepDeletions,
    }
  }

  action errored = {
    nondet s = sockets.oneOf()
    all {
      sockets.size() > 0,
      handle(Errored(s), sockets, seen),
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
      keepDeletions,
    }
  }

  /** A moderator deletes a committed post (delete_post); its notify goes out through waitUntil. */
  action deletePost = {
    nondet no = 1.to(MAX_COMMITS).oneOf()
    all {
      no <= committed,
      deleted' = deleted.union(Set(no)),
      deletedInflight' = deletedInflight.union(Set(no)),
      committed' = committed, stored' = stored, sockets' = sockets, seen' = seen, inflight' = inflight, nextSock' = nextSock,
      maxDelivered' = maxDelivered, sawBroadcast' = sawBroadcast, sawHello' = sawHello, sawPolicyClose' = sawPolicyClose, sawStaleNotify' = sawStaleNotify,
      heardDeleted' = heardDeleted, sawRelay' = sawRelay,
    }
  }

  /** A deletion notify reaches the DO (a runtime retry may deliver it again). */
  action deliverDeleted = {
    nondet no = deletedInflight.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      handle(NotifyDeleted(no), sockets, seen),
      deletedInflight' = if (keep) deletedInflight else deletedInflight.exclude(Set(no)),
      deleted' = deleted,
      committed' = committed, inflight' = inflight, nextSock' = nextSock, maxDelivered' = maxDelivered, sawStaleNotify' = sawStaleNotify,
    }
  }

  /** The runtime gave up on a deletion notify. */
  action dropDeleted = {
    nondet no = deletedInflight.oneOf()
    all {
      deletedInflight' = deletedInflight.exclude(Set(no)),
      deleted' = deleted,
      committed' = committed, stored' = stored, sockets' = sockets, seen' = seen, inflight' = inflight, nextSock' = nextSock,
      maxDelivered' = maxDelivered, sawBroadcast' = sawBroadcast, sawHello' = sawHello, sawPolicyClose' = sawPolicyClose, sawStaleNotify' = sawStaleNotify,
      heardDeleted' = heardDeleted, sawRelay' = sawRelay,
    }
  }

  action step = any {
    commit, deliverNotify, dropNotify, accept, message, close, errored, deletePost,
    all { deletedInflight.size() > 0, any { deliverDeleted, dropDeleted } },
  }

  // --- invariants ---
  /** The stored hint only moves forward: a late or duplicated notify never rolls it back. */
  val storedIsMaxDelivered = stored == maxDelivered
  val storedWithinCommitted = stored <= committed
  /** Clients never hear a lastNo that was not committed (client frames are not relayed). */
  val seenWithinCommitted = sockets.forall(s => seen.get(s) <= committed)
  /** Every connected socket knows the stored lastNo: by the hello when it joined late, by the broadcast otherwise. */
  val everySocketKnowsStored = sockets.forall(s => seen.get(s) >= stored)
  /** A socket only hears that a post was deleted when it was. */
  val heardOnlyDeleted = heardDeleted.keys().forall(s => heardDeleted.get(s).subseteq(deleted))
  val safety = storedIsMaxDelivered and storedWithinCommitted and seenWithinCommitted and everySocketKnowsStored and heardOnlyDeleted

  // --- reachability witnesses (violated by design) ---
  val neverBroadcast = not(sawBroadcast)
  val neverHello = not(sawHello)
  val neverPolicyClose = not(sawPolicyClose)
  val neverStaleNotify = not(sawStaleNotify)
  val neverRelayed = not(sawRelay)
}

module boardBatch {
  /** true models a driver that keeps the pending batch in a field: hibernation drops it. */
  const PENDING_IN_MEMORY: bool
  /** true models a client cache that replaces a row with whatever arrives (no max postCount). */
  const CLIENT_REPLACES: bool
  /** false models a room that forgets a deletion once the batch carrying it is flushed. */
  const TOMBSTONES: bool

  pure val THREADS = Set(1, 2)
  pure val MAX_VERSION = 3
  pure val MAX_SOCKETS = 3
  /** The version of a deleted thread: final, larger than any post count. */
  pure val DELETED = 100

  type Alarm = AlarmUnset | AlarmSet
  type BState =
    | BIdle({ pending: int -> int, alarm: Alarm, deleted: Set[int] })
    | BQueued({ pending: int -> int, alarm: Alarm, deleted: Set[int] })
    | BFlushing(int -> int)
    | BAnnouncing
  type BEvent = BNotify({ thread: int, version: int }) | BAlarm | BBoardDeleted
  type BEffect = StorePending(int -> int) | StoreDeleted(Set[int]) | SetAlarm | ClearPending | BroadcastBatch(int -> int) | BroadcastBoardDeleted

  pure def max(a: int, b: int): int = if (a > b) a else b

  /** Keeps the larger version per thread (idempotent, commutative). */
  pure def merge(pending: int -> int, t: int, v: int): int -> int =
    if (pending.keys().contains(t)) pending.set(t, max(pending.get(t), v)) else pending.put(t, v)

  // --- transition() ---
  pure def bTransition(st: BState, e: BEvent): BState = match st {
    | BIdle(i) => match e {
      | BNotify(c) =>
        if (i.deleted.contains(c.thread)) st
        else
          val merged = merge(i.pending, c.thread, c.version)
          val deleted = if (TOMBSTONES and c.version == DELETED) i.deleted.union(Set(c.thread)) else i.deleted
          if (merged == i.pending and i.alarm == AlarmSet) st else BQueued({ pending: merged, alarm: i.alarm, deleted: deleted })
      | BAlarm => if (i.pending.keys().size() > 0) BFlushing(i.pending) else st
      | BBoardDeleted => BAnnouncing
    }
    | _ => st
  }

  // --- fx() ---
  pure def bFx(st: BState): List[BEffect] = match st {
    | BIdle(_) => []
    | BQueued(q) => [StorePending(q.pending), StoreDeleted(q.deleted)].concat(if (q.alarm == AlarmUnset) [SetAlarm] else [])
    | BFlushing(b) => [ClearPending, BroadcastBatch(b)]
    | BAnnouncing => [BroadcastBoardDeleted]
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
  /** Tombstones in storage (the DO's `deleted` key). */
  var deletedStored: Set[int]
  var sawResurrect: bool
  /** Ghost: threads whose deletion has reached the room. */
  var knownDeleted: Set[int]
  var sawIgnoredStale: bool
  /** The board is deleted in D1, its boardDeleted notify is in flight, and the sockets that heard it. */
  var boardGone: bool
  var goneInflight: bool
  var heardGone: Set[int]

  /** The client drops a deleted row and forgets it: a later upsert of that thread is a new row again. */
  pure def applyRow(current: int, incoming: int): int = if (CLIENT_REPLACES or current == DELETED) incoming else max(current, incoming)

  pure def applyBatch(view: int -> int, batch: int -> int): int -> int = batch.keys().fold(view, (acc, t) => acc.set(t, applyRow(acc.get(t), batch.get(t))))

  /** The client's row for some live thread went back to an older version. */
  pure def regresses(view: int -> int, batch: int -> int): bool = batch.keys().exists(t => view.get(t) != DELETED and applyBatch(view, batch).get(t) < view.get(t))


  pure def flushViews(vs: int -> (int -> int), socks: Set[int], batch: int -> int): int -> (int -> int) = socks.mapBy(x => applyBatch(vs.get(x), batch))

  pure def anyRegress(vs: int -> (int -> int), socks: Set[int], batch: int -> int): bool = socks.exists(x => regresses(vs.get(x), batch))

  /** The DO driver: rebuild from storage (pending) and the runtime alarm, one transition, fx when changed. */
  action handle(e: BEvent, alarmBefore: Alarm): bool = {
    val before = BIdle({ pending: pending, alarm: alarmBefore, deleted: deletedStored })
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
      deletedStored' = effects.foldl(deletedStored, (acc, eff) => match eff { | StoreDeleted(d) => d | _ => acc }),
      // A stale upsert flushed before the deletion reaches the room is recovered by that deletion (caughtUpWhenQuiet).
      sawResurrect' = (sawResurrect or (isFlush and flushed.keys().exists(t => knownDeleted.contains(t) and flushed.get(t) != DELETED))),
      knownDeleted' = match e { | BNotify(c) => if (c.version == DELETED) knownDeleted.union(Set(c.thread)) else knownDeleted | _ => knownDeleted },
      sawIgnoredStale' = (sawIgnoredStale or (after == before and match e { | BNotify(c) => deletedStored.contains(c.thread) and c.version != DELETED | _ => false })),
      heardGone' = if (effects.select(x => x == BroadcastBoardDeleted).length() > 0) heardGone.union(sockets) else heardGone,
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
    deletedStored' = Set(),
    sawResurrect' = false,
    knownDeleted' = Set(),
    sawIgnoredStale' = false,
    boardGone' = false,
    goneInflight' = false,
    heardGone' = Set(),
  }

  action keepGone = all { boardGone' = boardGone, goneInflight' = goneInflight }

  /** create_thread / post commits a new version and sends notify through waitUntil. */
  action commit = {
    nondet t = THREADS.oneOf()
    all {
      latest.get(t) < MAX_VERSION,
      latest' = latest.set(t, latest.get(t) + 1),
      inflight' = inflight.union(Set({ thread: t, version: latest.get(t) + 1 })),
      pending' = pending, alarm' = alarm, sockets' = sockets, views' = views, nextSock' = nextSock,
      sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
      deletedStored' = deletedStored, sawResurrect' = sawResurrect, sawIgnoredStale' = sawIgnoredStale, knownDeleted' = knownDeleted,
      keepGone, heardGone' = heardGone,
    }
  }

  /** delete_thread / delete_board: the thread's final version, sent like any other change. */
  action deleteThread = {
    nondet t = THREADS.oneOf()
    all {
      latest.get(t) != DELETED,
      latest' = latest.set(t, DELETED),
      inflight' = inflight.union(Set({ thread: t, version: DELETED })),
      pending' = pending, alarm' = alarm, sockets' = sockets, views' = views, nextSock' = nextSock,
      sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
      deletedStored' = deletedStored, sawResurrect' = sawResurrect, sawIgnoredStale' = sawIgnoredStale, knownDeleted' = knownDeleted,
      keepGone, heardGone' = heardGone,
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
      latest' = latest, sockets' = sockets, nextSock' = nextSock, keepGone,
    }
  }

  /** The runtime fires the alarm (it unsets itself before alarm() runs). */
  action fireAlarm = all {
    alarm == AlarmSet,
    handle(BAlarm, AlarmUnset),
    latest' = latest, inflight' = inflight, sockets' = sockets, nextSock' = nextSock, keepGone,
  }

  /** Eviction after hibernation: fields are gone; storage and the runtime alarm stay. */
  action hibernate = all {
    pending' = if (PENDING_IN_MEMORY) Map() else pending,
    latest' = latest, inflight' = inflight, alarm' = alarm, sockets' = sockets, views' = views, nextSock' = nextSock,
    sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
    deletedStored' = deletedStored, sawResurrect' = sawResurrect, sawIgnoredStale' = sawIgnoredStale, knownDeleted' = knownDeleted,
    keepGone, heardGone' = heardGone,
  }

  /** A browser opens the board: the open triggers a list refetch, so its view starts at latest. */
  action connect = all {
    nextSock <= MAX_SOCKETS,
    sockets' = sockets.union(Set(nextSock)),
    views' = views.put(nextSock, latest),
    nextSock' = nextSock + 1,
    latest' = latest, inflight' = inflight, pending' = pending, alarm' = alarm,
    sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
    deletedStored' = deletedStored, sawResurrect' = sawResurrect, sawIgnoredStale' = sawIgnoredStale, knownDeleted' = knownDeleted,
    keepGone, heardGone' = heardGone,
  }

  /** delete_board soft-deletes the board in D1 and sends boardDeleted through waitUntil. */
  action deleteBoard = all {
    not(boardGone),
    boardGone' = true, goneInflight' = true,
    latest' = latest, inflight' = inflight, pending' = pending, alarm' = alarm, sockets' = sockets, views' = views, nextSock' = nextSock,
    sawFlush' = sawFlush, sawMerged' = sawMerged, sawRegress' = sawRegress,
    deletedStored' = deletedStored, sawResurrect' = sawResurrect, sawIgnoredStale' = sawIgnoredStale, knownDeleted' = knownDeleted, heardGone' = heardGone,
  }

  /** The boardDeleted notify reaches the DO; a runtime retry can deliver it again. */
  action deliverBoardDeleted = {
    nondet keep = Set(true, false).oneOf()
    all {
      goneInflight,
      handle(BBoardDeleted, alarm),
      goneInflight' = keep, boardGone' = boardGone,
      latest' = latest, inflight' = inflight, sockets' = sockets, nextSock' = nextSock,
    }
  }

  action step = any { commit, deleteThread, deliverNotify, fireAlarm, hibernate, connect, deleteBoard, deliverBoardDeleted }

  // --- invariants ---
  /** A pending batch always has an alarm that will flush it. */
  val noStrandedBatch = pending.keys().size() > 0 implies alarm == AlarmSet
  val viewWithinLatest = sockets.forall(s => THREADS.forall(t => views.get(s).get(t) <= latest.get(t)))
  /** A row never goes back to an older version, even when a late retry is flushed after a newer one. */
  val viewMonotone = not(sawRegress)
  /** Once the room has the deletion, it never broadcasts that thread again, whatever late retry arrives. */
  val deletedStaysDeleted = not(sawResurrect)
  /** Once every notify is delivered and flushed, every open board shows the latest version of every thread. */
  val caughtUpWhenQuiet = (inflight.size() == 0 and pending.keys().size() == 0 and alarm == AlarmUnset) implies sockets.forall(s => views.get(s) == latest)
  /** boardDeleted is heard only once the board is deleted, and announcing it leaves the batch as it was. */
  val goneOnlyWhenDeleted = heardGone.size() > 0 implies boardGone
  val safety = noStrandedBatch and viewWithinLatest and viewMonotone and caughtUpWhenQuiet and deletedStaysDeleted and goneOnlyWhenDeleted

  // --- reachability witnesses (violated by design) ---
  val neverFlush = not(sawFlush)
  val neverMergedBatch = not(sawMerged)
  val neverIgnoredStale = not(sawIgnoredStale)
  val neverAnnouncedGone = heardGone.size() == 0
}

module threadCorrect {
  import threadRoom(STORE_MAX = true, RELAY = false, HELLO = true, STORE_DELETED = false).*
}

module threadBugStoreLatest {
  import threadRoom(STORE_MAX = false, RELAY = false, HELLO = true, STORE_DELETED = false).*
}

module threadBugRelay {
  import threadRoom(STORE_MAX = true, RELAY = true, HELLO = true, STORE_DELETED = false).*
}

module threadBugNoHello {
  import threadRoom(STORE_MAX = true, RELAY = false, HELLO = false, STORE_DELETED = false).*
}

module threadBugStoreDeleted {
  import threadRoom(STORE_MAX = true, RELAY = false, HELLO = true, STORE_DELETED = true).*
}

module boardCorrect {
  import boardBatch(PENDING_IN_MEMORY = false, CLIENT_REPLACES = false, TOMBSTONES = true).*
}

module boardBugPendingInMemory {
  import boardBatch(PENDING_IN_MEMORY = true, CLIENT_REPLACES = false, TOMBSTONES = true).*
}

module boardBugClientReplaces {
  import boardBatch(PENDING_IN_MEMORY = false, CLIENT_REPLACES = true, TOMBSTONES = true).*
}

module boardBugNoTombstone {
  import boardBatch(PENDING_IN_MEMORY = false, CLIENT_REPLACES = false, TOMBSTONES = false).*
}
