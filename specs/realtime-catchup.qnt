// -*- mode: Bluespec; -*-
/**
 * Realtime catch-up: Room DO signal + HTTP pull (design spec §2.3, §10).
 *
 * One reader of one thread. The server commits posts 1..committed. After a commit, notify (RPC to
 * the Room DO, may fail) stores lastNo and broadcasts {type:"posted", lastNo} to the room's sockets.
 * Signals in flight are a set: delivered in any order (reordering), dropped, or delivered and kept
 * (duplication). A socket can go half-open (the room lost it, the client still thinks it is open).
 * The client starts from the SSR loader's last no (posts committed between SSR and the WS open are
 * caught by the pull on open). Pulls are served from any snapshot between the committed count at
 * issue time and now (a response can lag behind a signal), cut at LIMIT posts (hasMore), or fail.
 *
 * The client automaton mirrors packages/domain/src/thread-stream.ts 1:1:
 *   Phase / Pull / Client     <-> StreamPhase / StreamPull / StreamState
 *   Event constructors         <-> StreamEvent kinds; transition() <-> transition(); fx() <-> fx()
 *   dispatch()                 <-> the driver: transition, fx, then the `issued` acknowledgement
 * The room's notify / accept mirror packages/domain/src/room.ts (notify keeps the max lastNo and
 * broadcasts; accept sends hello lastNo).
 *
 * quiescent = pull idle, the tab visible, and a tick processed while visible after the last commit
 * (the fairness assumption: the 45 s periodic pull eventually happens).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/realtime-catchup.qnt
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 40                      # holds
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=bugAdvanceOnEmpty --invariant=shownIsCommittedPrefix --max-samples 10000 --max-steps 40   # violated (bug instance)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=bugIgnoreTickWhileInflight --invariant=caughtUpWhenQuiescent --max-samples 10000 --max-steps 40  # violated (bug instance)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverQuiescentWithPosts --max-samples 10000 --max-steps 40    # violated by design (witness)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverLimitCut --max-samples 10000 --max-steps 40              # violated by design (witness)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverLagging --max-samples 10000 --max-steps 40               # violated by design (witness)
 *   mise exec -- quint run specs/realtime-catchup.qnt --main=correct --invariant=neverStaleDropIgnored --max-samples 10000 --max-steps 40      # violated by design (witness)
 */
module realtimeCatchup {
  /** true models a client that treats an empty response as "caught up to targetNo". */
  const ADVANCE_ON_EMPTY: bool
  /** true models a client that drops a tick while a pull is in flight. */
  const IGNORE_TICK_WHILE_INFLIGHT: bool

  pure val LIMIT = 2
  pure val MAX_COMMITS = 5

  // --- the client automaton (thread-stream.ts) ---
  type Mark = Requested | Started
  type Phase = PConnecting(Mark) | POpen(int) | PBackoff(Mark) | PClosing(int) | PHidden
  type Pull = PIdle | PRequested | PInflight({ afterNo: int, followUp: bool }) | PLagging(Mark)
  type Client = { phase: Phase, lastSeenNo: int, targetNo: int, pull: Pull }
  /** EPulled lastNo = -1 is an empty page (null in TS). */
  type Event = EOpened(int) | EDropped(int) | ERetry | ESignaled(int) | EPulled({ lastNo: int, hasMore: bool }) | EPullFailed | ELagRetry | EVisible | EHidden | EOnline | ETick | EIssued
  type Effect = Connect | DoPull(int) | ScheduleRetry | SchedulePullRetry | CloseSocket(int)

  pure def max(a: int, b: int): int = if (a > b) a else b

  pure def isVisible(p: Phase): bool = match p {
    | PHidden => false
    | PClosing(_) => false
    | _ => true
  }

  pure def wantPull(p: Pull): Pull = match p {
    | PIdle => PRequested
    | PRequested => PRequested
    | PInflight(f) => PInflight({ ...f, followUp: true })
    | PLagging(_) => PRequested
  }

  pure def phaseOnOpened(p: Phase, sock: int): Phase = match p {
    | PConnecting(_) => POpen(sock)
    | POpen(_) => p
    | PBackoff(_) => PClosing(sock)
    | PClosing(_) => p
    | PHidden => PClosing(sock)
  }

  pure def phaseOnDropped(p: Phase, sock: int): Phase = match p {
    | PConnecting(_) => PBackoff(Requested)
    | POpen(s) => if (s == sock) PBackoff(Requested) else p
    | _ => p
  }

  pure def phaseOnHidden(p: Phase): Phase = match p {
    | POpen(s) => PClosing(s)
    | PConnecting(_) => PHidden
    | PBackoff(_) => PHidden
    | _ => p
  }

  pure def phaseOnIssued(p: Phase): Phase = match p {
    | PConnecting(_) => PConnecting(Started)
    | PBackoff(_) => PBackoff(Started)
    | PClosing(_) => PHidden
    | _ => p
  }

  pure def onPulled(c: Client, lastNo: int, hasMore: bool): Client = match c.pull {
    | PInflight(f) =>
      val seen = max(c.lastSeenNo, lastNo)
      val empty = seen == c.lastSeenNo
      if (empty and c.lastSeenNo < c.targetNo)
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

  pure def transition(c: Client, e: Event): Client = match e {
    | EOpened(sock) =>
      val opened = phaseOnOpened(c.phase, sock)
      val accepted = match c.phase { | PConnecting(_) => true | _ => false }
      { ...c, phase: opened, pull: if (accepted) wantPull(c.pull) else c.pull }
    | EDropped(sock) => { ...c, phase: phaseOnDropped(c.phase, sock) }
    | ERetry => { ...c, phase: match c.phase { | PBackoff(_) => PConnecting(Requested) | _ => c.phase } }
    | ESignaled(n) => {
        ...c,
        targetNo: max(c.targetNo, n),
        pull: if (n > c.lastSeenNo) wantPull(c.pull) else c.pull,
      }
    | EPulled(r) => onPulled(c, r.lastNo, r.hasMore)
    | EPullFailed => { ...c, pull: match c.pull { | PInflight(_) => PLagging(Requested) | _ => c.pull } }
    | ELagRetry => { ...c, pull: match c.pull { | PLagging(_) => PRequested | _ => c.pull } }
    | EVisible => match c.phase {
        | PHidden => { ...c, phase: PConnecting(Requested), pull: wantPull(c.pull) }
        | _ => c
      }
    | EHidden => { ...c, phase: phaseOnHidden(c.phase), pull: match c.pull { | PLagging(_) => PIdle | _ => c.pull } }
    | EOnline => {
        ...c,
        phase: match c.phase { | PBackoff(_) => PConnecting(Requested) | _ => c.phase },
        pull: if (isVisible(c.phase)) wantPull(c.pull) else c.pull,
      }
    | ETick =>
      val skip = IGNORE_TICK_WHILE_INFLIGHT and match c.pull { | PInflight(_) => true | _ => false }
      if (isVisible(c.phase) and not(skip)) { ...c, pull: wantPull(c.pull) } else c
    | EIssued => {
        ...c,
        phase: phaseOnIssued(c.phase),
        pull: match c.pull {
          | PRequested => PInflight({ afterNo: c.lastSeenNo, followUp: false })
          | PLagging(_) => PLagging(Started)
          | _ => c.pull
        },
      }
  }

  pure def phaseFx(p: Phase): List[Effect] = match p {
    | PConnecting(m) => if (m == Requested) [Connect] else []
    | PBackoff(m) => if (m == Requested) [ScheduleRetry] else []
    | PClosing(s) => [CloseSocket(s)]
    | _ => []
  }

  pure def pullFx(c: Client): List[Effect] = match c.pull {
    | PRequested => [DoPull(c.lastSeenNo)]
    | PLagging(m) => if (m == Requested) [SchedulePullRetry] else []
    | _ => []
  }

  pure def fx(c: Client): List[Effect] = phaseFx(c.phase).concat(pullFx(c))

  // --- environment ---
  var committed: int
  var roomLastNo: int
  /** The room holds the client's current socket (false after a half-open drop or a close). */
  var roomHasClient: bool
  var signals: Set[int]
  var client: Client
  /** Posts the reader shows, in the order they were added. */
  var shown: List[int]
  var nextSock: int
  /** Committed count when the in-flight pull was issued (the lowest snapshot it can see). */
  var pullMinSnap: int
  // ghosts
  var pullsIssued: int
  var pullsAnswered: int
  var tickedSinceCommit: bool
  var sawLimitCut: bool
  var sawLagging: bool
  var sawStaleDropIgnored: bool

  pure def isPull(x: Effect): bool = match x { | DoPull(_) => true | _ => false }
  pure def isInflight(p: Pull): bool = match p { | PInflight(_) => true | _ => false }
  pure def isOpen(p: Phase): bool = match p { | POpen(_) => true | _ => false }
  pure def isLagging(p: Pull): bool = match p { | PLagging(_) => true | _ => false }

  /** The driver: transition, run fx (pulls recorded on the environment), acknowledge with `issued`. */
  action dispatch(e: Event): bool = {
    val c1 = transition(client, e)
    val pulls = fx(c1).select(isPull).length()
    all {
      client' = transition(c1, EIssued),
      pullsIssued' = pullsIssued + pulls,
      pullMinSnap' = if (pulls > 0) committed else pullMinSnap,
      sawLagging' = (sawLagging or isLagging(c1.pull)),
    }
  }

  action unchangedServer = all {
    committed' = committed,
    roomLastNo' = roomLastNo,
    roomHasClient' = roomHasClient,
    signals' = signals,
  }

  action unchangedReader = all {
    shown' = shown,
    nextSock' = nextSock,
    pullsAnswered' = pullsAnswered,
    tickedSinceCommit' = tickedSinceCommit,
    sawLimitCut' = sawLimitCut,
    sawStaleDropIgnored' = sawStaleDropIgnored,
  }

  action unchangedDriver = all {
    client' = client,
    pullsIssued' = pullsIssued,
    pullMinSnap' = pullMinSnap,
    sawLagging' = sawLagging,
  }

  action init = all {
    nondet c0 = 0.to(2).oneOf()
    all {
      committed' = c0,
      roomLastNo' = c0,
      shown' = range(1, c0 + 1),
      // the driver mounted with initialStream(c0) and ran fx once: connect, then `issued`
      client' = { phase: PConnecting(Started), lastSeenNo: c0, targetNo: c0, pull: PIdle },
    },
    roomHasClient' = false,
    signals' = Set(),
    nextSock' = 1,
    pullMinSnap' = 0,
    pullsIssued' = 0,
    pullsAnswered' = 0,
    tickedSinceCommit' = false,
    sawLimitCut' = false,
    sawLagging' = false,
    sawStaleDropIgnored' = false,
  }

  /** A post commits; notify (room.ts notify: keep the max lastNo, broadcast) may fail. */
  action commit = all {
    committed < MAX_COMMITS,
    nondet notifyOk = Set(true, false).oneOf()
    all {
      roomLastNo' = if (notifyOk) max(roomLastNo, committed + 1) else roomLastNo,
      signals' = if (notifyOk and roomHasClient) signals.union(Set(committed + 1)) else signals,
    },
    committed' = committed + 1,
    roomHasClient' = roomHasClient,
    tickedSinceCommit' = false,
    shown' = shown, nextSock' = nextSock, pullsAnswered' = pullsAnswered, sawLimitCut' = sawLimitCut, sawStaleDropIgnored' = sawStaleDropIgnored,
    unchangedDriver,
  }

  /** A signal reaches the client; kept = delivered again later (duplication). */
  action deliverSignal = all {
    roomHasClient,
    isOpen(client.phase),
    signals != Set(),
    nondet n = signals.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      dispatch(ESignaled(n)),
      signals' = if (keep) signals else signals.exclude(Set(n)),
    },
    committed' = committed, roomLastNo' = roomLastNo, roomHasClient' = roomHasClient,
    unchangedReader,
  }

  action dropSignal = all {
    signals != Set(),
    nondet n = signals.oneOf()
    signals' = signals.exclude(Set(n)),
    committed' = committed, roomLastNo' = roomLastNo, roomHasClient' = roomHasClient,
    unchangedReader,
    unchangedDriver,
  }

  /** The room loses the socket; the client is not told. */
  action halfOpen = all {
    roomHasClient,
    roomHasClient' = false,
    signals' = Set(),
    committed' = committed, roomLastNo' = roomLastNo,
    unchangedReader,
    unchangedDriver,
  }

  /** The dial succeeds: room.ts accept sends hello lastNo, then the client gets `opened` (subscribe, then pull). */
  action dialOk = all {
    client.phase == PConnecting(Started),
    dispatch(EOpened(nextSock)),
    roomHasClient' = true,
    signals' = if (roomLastNo > 0) Set(roomLastNo) else Set(),
    nextSock' = nextSock + 1,
    committed' = committed, roomLastNo' = roomLastNo,
    shown' = shown, pullsAnswered' = pullsAnswered, tickedSinceCommit' = tickedSinceCommit, sawLimitCut' = sawLimitCut, sawStaleDropIgnored' = sawStaleDropIgnored,
  }

  action dialFail = all {
    client.phase == PConnecting(Started),
    dispatch(EDropped(0)),
    unchangedServer,
    unchangedReader,
  }

  /** The current socket closes on both ends. */
  action socketDrop = all {
    isOpen(client.phase),
    dispatch(EDropped(match client.phase { | POpen(s) => s | _ => 0 })),
    roomHasClient' = false,
    signals' = Set(),
    committed' = committed, roomLastNo' = roomLastNo,
    unchangedReader,
  }

  /** onclose of an older socket arrives late; it must not drop the current one. */
  action staleDrop = all {
    isOpen(client.phase),
    dispatch(EDropped(-1)),
    unchangedServer,
    shown' = shown, nextSock' = nextSock, pullsAnswered' = pullsAnswered, tickedSinceCommit' = tickedSinceCommit, sawLimitCut' = sawLimitCut,
    sawStaleDropIgnored' = true,
  }

  action retryFires = all {
    client.phase == PBackoff(Started),
    dispatch(ERetry),
    unchangedServer,
    unchangedReader,
  }

  action tick = all {
    dispatch(ETick),
    tickedSinceCommit' = (tickedSinceCommit or isVisible(client.phase)),
    unchangedServer,
    shown' = shown, nextSock' = nextSock, pullsAnswered' = pullsAnswered, sawLimitCut' = sawLimitCut, sawStaleDropIgnored' = sawStaleDropIgnored,
  }

  /** Hidden closes an open socket (closeSocket), which also leaves the room. */
  action hide = all {
    dispatch(EHidden),
    roomHasClient' = if (isOpen(client.phase)) false else roomHasClient,
    signals' = if (isOpen(client.phase)) Set() else signals,
    committed' = committed, roomLastNo' = roomLastNo,
    unchangedReader,
  }

  action show = all { dispatch(EVisible), unchangedServer, unchangedReader }

  action online = all { dispatch(EOnline), unchangedServer, unchangedReader }

  action lagRetryFires = all {
    client.pull == PLagging(Started),
    dispatch(ELagRetry),
    unchangedServer,
    unchangedReader,
  }

  /** The in-flight pull answers from a snapshot in [pullMinSnap, committed], cut at LIMIT. */
  action respond = all {
    isInflight(client.pull),
    val afterNo = match client.pull { | PInflight(f) => f.afterNo | _ => 0 }
    nondet snap = pullMinSnap.to(committed).oneOf()
    val upTo = if (snap > afterNo + LIMIT) afterNo + LIMIT else snap
    val page = range(afterNo + 1, upTo + 1)
    val hasMore = snap > afterNo + LIMIT
    all {
      dispatch(EPulled({ lastNo: if (page.length() > 0) upTo else -1, hasMore: hasMore })),
      shown' = shown.concat(page),
      sawLimitCut' = (sawLimitCut or hasMore),
    },
    pullsAnswered' = pullsAnswered + 1,
    unchangedServer,
    nextSock' = nextSock, tickedSinceCommit' = tickedSinceCommit, sawStaleDropIgnored' = sawStaleDropIgnored,
  }

  action pullFail = all {
    isInflight(client.pull),
    dispatch(EPullFailed),
    pullsAnswered' = pullsAnswered + 1,
    unchangedServer,
    shown' = shown, nextSock' = nextSock, tickedSinceCommit' = tickedSinceCommit, sawLimitCut' = sawLimitCut, sawStaleDropIgnored' = sawStaleDropIgnored,
  }

  action step = any {
    commit, deliverSignal, dropSignal, halfOpen, dialOk, dialFail, socketDrop, staleDrop, retryFires,
    tick, hide, show, online, lagRetryFires, respond, respond, pullFail,
  }

  // --- invariants ---
  val shownIsCommittedPrefix = shown == range(1, client.lastSeenNo + 1) and client.lastSeenNo <= committed
  val noDuplicateNo = shown.indices().forall(i => shown.indices().forall(j => i == j or shown[i] != shown[j]))
  val singleFlight = pullsIssued - pullsAnswered <= 1 and pullsIssued - pullsAnswered >= 0
  val quiescent = client.pull == PIdle and isVisible(client.phase) and tickedSinceCommit
  val caughtUpWhenQuiescent = quiescent implies client.lastSeenNo == committed
  val safety = shownIsCommittedPrefix and noDuplicateNo and singleFlight and caughtUpWhenQuiescent

  // --- reachability witnesses (violated by design) ---
  val neverQuiescentWithPosts = not(quiescent and committed > 0)
  val neverLimitCut = not(sawLimitCut)
  val neverLagging = not(sawLagging)
  val neverStaleDropIgnored = not(sawStaleDropIgnored and isOpen(client.phase))
}

module correct {
  import realtimeCatchup(ADVANCE_ON_EMPTY = false, IGNORE_TICK_WHILE_INFLIGHT = false).*
}

module bugAdvanceOnEmpty {
  import realtimeCatchup(ADVANCE_ON_EMPTY = true, IGNORE_TICK_WHILE_INFLIGHT = false).*
}

module bugIgnoreTickWhileInflight {
  import realtimeCatchup(ADVANCE_ON_EMPTY = false, IGNORE_TICK_WHILE_INFLIGHT = true).*
}
