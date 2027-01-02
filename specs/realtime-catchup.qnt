// -*- mode: Bluespec; -*-
/**
 * Realtime catch-up: Room DO signal + HTTP pull (design spec §2.3, §10).
 *
 * One reader of one thread. The server commits posts 1..committed. After a commit, notify (RPC to
 * the Room DO, may fail) stores lastNo and broadcasts {type:"posted", lastNo} to the room's sockets.
 * Signals in flight are a set: delivered in any order (reordering), dropped, or delivered and kept
 * (duplication). A socket can go half-open (the room lost it, the client still thinks it is open).
 * Dials are environment state: each one resolves (opens or fails) at any later step, so a dial can
 * outlive the phase that started it (hide, show, reconnect). The tab's visibility is its own variable.
 * The client starts from the SSR loader's last no (posts committed between SSR and the WS open are
 * caught by the pull on open). Pulls are served from any snapshot between the committed count at
 * issue time and now (a response can lag behind a signal), cut at LIMIT posts (hasMore), or fail.
 *
 * The client automaton mirrors packages/domain/src/thread-stream.ts 1:1:
 *   Phase / Dial / Pull / Client  <-> StreamPhase / Dial / StreamPull / StreamState
 *   Client.delay                  <-> StreamState.ticker.delay (a signal puts the next periodic pull off, once)
 *   Event constructors            <-> StreamEvent kinds; transition() <-> transition(); fx() <-> fx()
 *   drive()                       <-> the driver: transition, fx, `issued`, then the effects (connect
 *                                     creates a socket and dispatches `dialed` at once)
 * Retry counts and delays are left out (timing only). The heartbeat (abstracted here as halfOpenCloses), the
 * tick and timer sequence numbers, the StrictMode lifecycle, board frames and post re-reads are in
 * specs/stream-lifecycle.qnt. The room's notify / accept mirror
 * packages/domain/src/room.ts (notify keeps the max lastNo and broadcasts; accept sends hello lastNo).
 *
 * quiescent = pull idle, the tab visible, and two ticks on a visible page since the last commit (the fairness
 * assumption: the 45 s timer eventually fires). One is not enough: a tick that a signal put off only starts the
 * timer again. The one after it always pulls, so the pull for a post whose signal was lost is asked for within 90 s
 * (it waits for one in flight, and may lag or fail and is then tried again).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/realtime-catchup.qnt
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 40                                   # holds
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=bugAdvanceOnEmpty --invariant=shownIsCommittedPrefix --max-samples 10000 --max-steps 40         # violated (bug instance)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=bugIgnoreTickWhileInflight --invariant=caughtUpWhenQuiescent --max-samples 10000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=bugPostponeAlways --invariant=putOffOnce --max-samples 10000 --max-steps 40                    # violated (bug instance: a post whose signal was lost waits as long as others come)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=bugLateOpenHides --invariant=visibleTabNotHidden --max-samples 10000 --max-steps 40             # violated (bug instance)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverQuiescentWithPosts --max-samples 10000 --max-steps 40                 # violated by design (witness)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=caughtUpAfterOneTick --max-samples 10000 --max-steps 40                    # violated by design (witness: the tick was put off)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverLimitCut --max-samples 10000 --max-steps 40                           # violated by design (witness)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverLagging --max-samples 10000 --max-steps 40                            # violated by design (witness)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverLateOpen --max-samples 10000 --max-steps 40                           # violated by design (witness)
 */
module realtimeCatchup {
  /** true models a client that treats an empty response as "caught up to targetNo". */
  const ADVANCE_ON_EMPTY: bool
  /** true models a client that drops a tick while a pull is in flight. */
  const IGNORE_TICK_WHILE_INFLIGHT: bool
  /** true models the first draft: a socket opening during backoff moved the phase to hidden. */
  const LATE_OPEN_HIDES: bool
  /** false models signals that put the periodic pull off again and again. */
  const POSTPONE_ONCE: bool

  pure val LIMIT = 2
  pure val MAX_COMMITS = 4
  pure val MAX_SOCKETS = 6

  // --- the client automaton (thread-stream.ts) ---
  type Mark = Requested | Started
  type Dial = DRequested | DDialing(int)
  type Phase = PConnecting(Dial) | POpen(int) | PBackoff(Mark) | PHidden
  type Pull = PIdle | PRequested | PInflight({ afterNo: int, followUp: bool }) | PLagging(Mark)
  /** Asked: a signal came, so the next tick starts the timer again instead of pulling; Spent: the last one did, so the next one pulls. */
  type Delay = NotAsked | Asked | Spent
  type Client = { phase: Phase, lastSeenNo: int, targetNo: int, pull: Pull, discard: Set[int], delay: Delay }
  /** EPulled lastNo = -1 is an empty page (null in TS). */
  type Event =
    | EDialed(int) | EOpened(int) | EDropped(int) | ERetry | ESignaled(int) | EPulled({ lastNo: int, hasMore: bool })
    | EPullFailed | ELagRetry | EVisible | EHidden | EOnline | ETick | EIssued
  type Effect = CloseSocket(int) | Connect | ScheduleRetry | DoPull(int) | SchedulePullRetry

  pure def max(a: int, b: int): int = if (a > b) a else b

  pure def isVisible(p: Phase): bool = p != PHidden

  pure def currentSocket(p: Phase): int = match p {
    | PConnecting(d) => match d { | DDialing(s) => s | DRequested => -1 }
    | POpen(s) => s
    | _ => -1
  }

  pure def wantPull(p: Pull): Pull = match p {
    | PIdle => PRequested
    | PRequested => PRequested
    | PInflight(f) => PInflight({ ...f, followUp: true })
    | PLagging(_) => PRequested
  }

  pure def postpone(d: Delay): Delay = if (d == Spent and POSTPONE_ONCE) Spent else Asked

  pure def discard(c: Client, s: int): Client = { ...c, discard: c.discard.union(Set(s)) }

  pure def onDialed(c: Client, s: int): Client = match c.phase {
    | PConnecting(d) => if (d == DRequested) { ...c, phase: PConnecting(DDialing(s)) } else discard(c, s)
    | _ => discard(c, s)
  }

  pure def onOpened(c: Client, s: int): Client = match c.phase {
    | PConnecting(d) => if (d == DDialing(s)) { ...c, phase: POpen(s), pull: wantPull(c.pull) } else discard(c, s)
    | POpen(o) => if (o == s) c else discard(c, s)
    | PBackoff(_) => if (LATE_OPEN_HIDES) { ...discard(c, s), phase: PHidden } else discard(c, s)
    | PHidden => discard(c, s)
  }

  pure def onDropped(c: Client, s: int): Client = match c.phase {
    | PConnecting(d) => if (d == DDialing(s)) { ...c, phase: PBackoff(Requested) } else c
    | POpen(o) => if (o == s) { ...c, phase: PBackoff(Requested) } else c
    | _ => c
  }

  pure def onHidden(c: Client): Client = {
    val pull = match c.pull { | PLagging(_) => PIdle | _ => c.pull }
    val s = currentSocket(c.phase)
    val closed = if (s >= 0) discard(c, s) else c
    { ...closed, phase: PHidden, pull: pull }
  }

  pure def onPulled(c: Client, lastNo: int, hasMore: bool): Client = match c.pull {
    | PInflight(f) =>
      val seen = max(c.lastSeenNo, lastNo)
      if (seen == c.lastSeenNo and c.lastSeenNo < c.targetNo)
        if (ADVANCE_ON_EMPTY) { ...c, lastSeenNo: c.targetNo, pull: PIdle }
        else { ...c, pull: PLagging(Requested) }
      else {
        ...c,
        lastSeenNo: seen,
        targetNo: max(c.targetNo, seen),
        pull: if (hasMore or f.followUp or seen < c.targetNo) PRequested else PIdle,
      }
    | _ => c
  }

  pure def onIssued(c: Client): Client = {
    ...c,
    discard: Set(),
    phase: match c.phase { | PBackoff(_) => PBackoff(Started) | _ => c.phase },
    pull: match c.pull {
      | PRequested => PInflight({ afterNo: c.lastSeenNo, followUp: false })
      | PLagging(_) => PLagging(Started)
      | _ => c.pull
    },
  }

  pure def onTick(c: Client): Client =
    if (c.delay == Asked) { ...c, delay: Spent }
    else {
      val skip = IGNORE_TICK_WHILE_INFLIGHT and match c.pull { | PInflight(_) => true | _ => false }
      { ...c, delay: NotAsked, pull: if (isVisible(c.phase) and not(skip)) wantPull(c.pull) else c.pull }
    }

  pure def transition(c: Client, e: Event): Client = match e {
    | EDialed(s) => onDialed(c, s)
    | EOpened(s) => onOpened(c, s)
    | EDropped(s) => onDropped(c, s)
    | ERetry => match c.phase { | PBackoff(_) => { ...c, phase: PConnecting(DRequested) } | _ => c }
    | ESignaled(n) => { ...c, delay: postpone(c.delay), targetNo: max(c.targetNo, n), pull: if (n > c.lastSeenNo) wantPull(c.pull) else c.pull }
    | EPulled(r) => onPulled(c, r.lastNo, r.hasMore)
    | EPullFailed => { ...c, pull: match c.pull { | PInflight(_) => PLagging(Requested) | _ => c.pull } }
    | ELagRetry => { ...c, pull: match c.pull { | PLagging(_) => PRequested | _ => c.pull } }
    | EVisible => if (c.phase == PHidden) { ...c, phase: PConnecting(DRequested), pull: wantPull(c.pull) } else c
    | EHidden => onHidden(c)
    | EOnline => {
        ...c,
        phase: match c.phase { | PBackoff(_) => PConnecting(DRequested) | _ => c.phase },
        pull: if (isVisible(c.phase)) wantPull(c.pull) else c.pull,
      }
    | ETick => onTick(c)
    | EIssued => onIssued(c)
  }

  pure def phaseFx(p: Phase): List[Effect] = match p {
    | PConnecting(d) => if (d == DRequested) [Connect] else []
    | PBackoff(m) => if (m == Requested) [ScheduleRetry] else []
    | _ => []
  }

  pure def pullFx(c: Client): List[Effect] = match c.pull {
    | PRequested => [DoPull(c.lastSeenNo)]
    | PLagging(m) => if (m == Requested) [SchedulePullRetry] else []
    | _ => []
  }

  pure def closeFx(c: Client): List[Effect] = c.discard.fold([], (acc, s) => acc.append(CloseSocket(s)))

  pure def fx(c: Client): List[Effect] = closeFx(c).concat(phaseFx(c.phase)).concat(pullFx(c))

  // --- the world: server, room, network, tab, reader (one record, so actions can call the driver) ---
  type World = {
    committed: int,
    roomLastNo: int,
    roomSockets: Set[int],
    closed: Set[int],
    dials: Set[int],
    signals: Set[(int, int)],
    client: Client,
    tabVisible: bool,
    shown: List[int],
    nextSock: int,
    pullMinSnap: int,
    pullsIssued: int,
    pullsAnswered: int,
    ticksSinceCommit: int,
    ticksPutOff: int,
    sawLimitCut: bool,
    sawLagging: bool,
    sawLateOpen: bool,
  }

  /**
   * roomSockets: sockets the room holds. closed: sockets the client closed. dials: dials not resolved
   * yet. signals: (socket, lastNo) in flight. shown: posts the reader shows, in order. pullMinSnap:
   * committed when the in-flight pull was issued. pulls*, ticksSinceCommit (on a visible page), ticksPutOff (in a row), saw*: ghosts.
   */
  var w: World

  pure def closeSocket(world: World, s: int): World = {
    ...world,
    closed: world.closed.union(Set(s)),
    roomSockets: world.roomSockets.exclude(Set(s)),
    signals: world.signals.filter(x => x._1 != s),
  }

  /** The driver: transition, fx, `issued`, then run the effects; connect dispatches `dialed` at once. */
  pure def drive(world: World, e: Event): World = {
    val c1 = transition(world.client, e)
    val effects = fx(c1)
    val pulls = effects.select(x => match x { | DoPull(_) => true | _ => false }).length()
    val connects = effects.select(x => x == Connect).length()
    val closing = effects.foldl(Set(), (acc, x) => match x { | CloseSocket(s) => acc.union(Set(s)) | _ => acc })
    val issued = {
      ...world,
      client: transition(c1, EIssued),
      pullsIssued: world.pullsIssued + pulls,
      pullMinSnap: if (pulls > 0) world.committed else world.pullMinSnap,
      sawLagging: world.sawLagging or match c1.pull { | PLagging(_) => true | _ => false },
    }
    val afterClose = closing.fold(issued, (acc, s) => closeSocket(acc, s))
    if (connects > 0) {
      ...afterClose,
      dials: afterClose.dials.union(Set(world.nextSock)),
      nextSock: world.nextSock + 1,
      client: transition(afterClose.client, EDialed(world.nextSock)),
    } else afterClose
  }

  action init = {
    nondet c0 = 0.to(2).oneOf()
    // initialStream(c0): connecting with a requested dial; the driver runs fx once on mount
    w' = drive({
      committed: c0,
      roomLastNo: c0,
      roomSockets: Set(),
      closed: Set(),
      dials: Set(),
      signals: Set(),
      client: { phase: PConnecting(DRequested), lastSeenNo: c0, targetNo: c0, pull: PIdle, discard: Set(), delay: NotAsked },
      tabVisible: true,
      shown: range(1, c0 + 1),
      nextSock: 1,
      pullMinSnap: 0,
      pullsIssued: 0,
      pullsAnswered: 0,
      ticksSinceCommit: 0,
      ticksPutOff: 0,
      sawLimitCut: false,
      sawLagging: false,
      sawLateOpen: false,
    }, EIssued)
  }

  /** A post commits; notify (room.ts notify: keep the max lastNo, broadcast) may fail. */
  action commit = all {
    w.committed < MAX_COMMITS,
    nondet notifyOk = Set(true, false).oneOf()
    val n = w.committed + 1
    w' = {
      ...w,
      committed: n,
      roomLastNo: if (notifyOk) max(w.roomLastNo, n) else w.roomLastNo,
      signals: if (notifyOk) w.signals.union(w.roomSockets.map(s => (s, n))) else w.signals,
      ticksSinceCommit: 0,
    },
  }

  /** A signal reaches the client over a live socket; kept = delivered again later (duplication). */
  action deliverSignal = all {
    w.signals != Set(),
    nondet sig = w.signals.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      w.roomSockets.contains(sig._1),
      w' = drive({ ...w, signals: if (keep) w.signals else w.signals.exclude(Set(sig)) }, ESignaled(sig._2)),
    },
  }

  action dropSignal = all {
    w.signals != Set(),
    nondet sig = w.signals.oneOf()
    w' = { ...w, signals: w.signals.exclude(Set(sig)) },
  }

  /** The room loses a socket; the client is not told. */
  action halfOpen = all {
    w.roomSockets != Set(),
    nondet s = w.roomSockets.oneOf()
    w' = { ...w, roomSockets: w.roomSockets.exclude(Set(s)), signals: w.signals.filter(x => x._1 != s) },
  }

  /** `raced`: an open already queued when the client closed the connecting socket still fires. */
  pure def openDial(world: World, s: int, raced: bool): World = {
    val pending = { ...world, dials: world.dials.exclude(Set(s)) }
    if (world.closed.contains(s) and not(raced)) drive(pending, EDropped(s))
    else drive({
      ...pending,
      roomSockets: pending.roomSockets.union(Set(s)),
      signals: if (world.roomLastNo > 0) pending.signals.union(Set((s, world.roomLastNo))) else pending.signals,
      sawLateOpen: pending.sawLateOpen or currentSocket(world.client.phase) != s,
    }, EOpened(s))
  }

  /** A pending dial opens: room.ts accept sends hello lastNo, then the client gets `opened`. */
  action dialOpens = all {
    w.dials != Set(),
    nondet s = w.dials.oneOf()
    nondet raced = Set(true, false).oneOf()
    w' = openDial(w, s, raced),
  }

  action dialFails = all {
    w.dials != Set(),
    nondet s = w.dials.oneOf()
    w' = drive({ ...w, dials: w.dials.exclude(Set(s)) }, EDropped(s)),
  }

  /** A live socket closes on both ends. */
  action socketDrops = all {
    w.roomSockets != Set(),
    nondet s = w.roomSockets.oneOf()
    w' = drive({ ...w, roomSockets: w.roomSockets.exclude(Set(s)), signals: w.signals.filter(x => x._1 != s) }, EDropped(s)),
  }

  /** The client's socket finally closes after the room already lost it (half-open). */
  action halfOpenCloses = all {
    match w.client.phase { | POpen(s) => not(w.roomSockets.contains(s)) | _ => false },
    w' = drive(w, EDropped(currentSocket(w.client.phase))),
  }

  action retryFires = all {
    w.client.phase == PBackoff(Started),
    w' = drive(w, ERetry),
  }

  /** The timer goes on in a hidden tab, without a pull. */
  action tick = w' = drive({
    ...w,
    ticksSinceCommit: if (w.tabVisible) w.ticksSinceCommit + 1 else w.ticksSinceCommit,
    ticksPutOff: if (w.client.delay == Asked) w.ticksPutOff + 1 else 0,
  }, ETick)

  action hide = all {
    w.tabVisible,
    w' = drive({ ...w, tabVisible: false }, EHidden),
  }

  action show = all {
    not(w.tabVisible),
    w' = drive({ ...w, tabVisible: true }, EVisible),
  }

  action online = w' = drive(w, EOnline)

  action lagRetryFires = all {
    w.client.pull == PLagging(Started),
    w' = drive(w, ELagRetry),
  }

  /** The in-flight pull answers from a snapshot in [pullMinSnap, committed], cut at LIMIT. */
  action respond = all {
    match w.client.pull { | PInflight(_) => true | _ => false },
    val afterNo = match w.client.pull { | PInflight(f) => f.afterNo | _ => 0 }
    nondet snap = w.pullMinSnap.to(w.committed).oneOf()
    val upTo = if (snap > afterNo + LIMIT) afterNo + LIMIT else snap
    val page = range(afterNo + 1, upTo + 1)
    val hasMore = snap > afterNo + LIMIT
    w' = drive(
      { ...w, shown: w.shown.concat(page), pullsAnswered: w.pullsAnswered + 1, sawLimitCut: w.sawLimitCut or hasMore },
      EPulled({ lastNo: if (page.length() > 0) upTo else -1, hasMore: hasMore }),
    ),
  }

  action pullFails = all {
    match w.client.pull { | PInflight(_) => true | _ => false },
    w' = drive({ ...w, pullsAnswered: w.pullsAnswered + 1 }, EPullFailed),
  }

  action step = all {
    w.nextSock <= MAX_SOCKETS,
    any {
      commit, deliverSignal, dropSignal, halfOpen, dialOpens, dialFails, socketDrops, halfOpenCloses, retryFires,
      tick, hide, show, online, lagRetryFires, respond, respond, pullFails,
    },
  }

  // --- invariants ---
  val shownIsCommittedPrefix = w.shown == range(1, w.client.lastSeenNo + 1) and w.client.lastSeenNo <= w.committed
  val noDuplicateNo = w.shown.indices().forall(i => w.shown.indices().forall(j => i == j or w.shown[i] != w.shown[j]))
  val singleFlight = w.pullsIssued - w.pullsAnswered <= 1 and w.pullsIssued - w.pullsAnswered >= 0
  val settled = w.client.pull == PIdle and w.tabVisible
  val caughtUp = w.client.lastSeenNo == w.committed
  val quiescent = settled and w.ticksSinceCommit >= 2
  val caughtUpWhenQuiescent = quiescent implies caughtUp
  /** Signals put the periodic pull off by one tick, however many come. */
  val putOffOnce = w.ticksPutOff <= 1
  /** A visible tab is never left in the hidden phase (it would never reconnect), and a hidden one never dials. */
  val visibleTabNotHidden = w.tabVisible == isVisible(w.client.phase)
  /** The room holds no socket of this client except the current one. */
  val noLeakedSocket = w.roomSockets.forall(s => s == currentSocket(w.client.phase))
  /** The current dial or socket is never one the client closed. */
  val currentNotClosed = not(w.closed.contains(currentSocket(w.client.phase)))
  val safety = shownIsCommittedPrefix and noDuplicateNo and singleFlight and caughtUpWhenQuiescent and putOffOnce and visibleTabNotHidden and noLeakedSocket and currentNotClosed

  // --- reachability witnesses (violated by design) ---
  val neverQuiescentWithPosts = not(quiescent and w.committed > 0)
  val caughtUpAfterOneTick = (settled and w.ticksSinceCommit == 1) implies caughtUp
  val neverLimitCut = not(w.sawLimitCut)
  val neverLagging = not(w.sawLagging)
  val neverLateOpen = not(w.sawLateOpen)
}

module correct {
  import realtimeCatchup(ADVANCE_ON_EMPTY = false, IGNORE_TICK_WHILE_INFLIGHT = false, LATE_OPEN_HIDES = false, POSTPONE_ONCE = true).*
}

module bugAdvanceOnEmpty {
  import realtimeCatchup(ADVANCE_ON_EMPTY = true, IGNORE_TICK_WHILE_INFLIGHT = false, LATE_OPEN_HIDES = false, POSTPONE_ONCE = true).*
}

module bugIgnoreTickWhileInflight {
  import realtimeCatchup(ADVANCE_ON_EMPTY = false, IGNORE_TICK_WHILE_INFLIGHT = true, LATE_OPEN_HIDES = false, POSTPONE_ONCE = true).*
}

module bugPostponeAlways {
  import realtimeCatchup(ADVANCE_ON_EMPTY = false, IGNORE_TICK_WHILE_INFLIGHT = false, LATE_OPEN_HIDES = false, POSTPONE_ONCE = false).*
}

module bugLateOpenHides {
  import realtimeCatchup(ADVANCE_ON_EMPTY = false, IGNORE_TICK_WHILE_INFLIGHT = false, LATE_OPEN_HIDES = true, POSTPONE_ONCE = true).*
}
