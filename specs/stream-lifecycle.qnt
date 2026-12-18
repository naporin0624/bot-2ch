// -*- mode: Bluespec; -*-
/**
 * The stream automaton's own timers and lifecycle (packages/domain/src/thread-stream.ts), beside the catch-up
 * in realtime-catchup.qnt. That spec abstracts the heartbeat as `halfOpenCloses` (the client finally drops a
 * socket the room lost); this one models how the drop is decided, plus the other state the driver used to hold
 * outside the automaton: the periodic tick, the StrictMode teardown, the board frames that arrive while the
 * list is refetched, and the re-read of a deleted post.
 *
 * Every timer the automaton asks for carries a sequence number (and the heartbeat its socket). The driver never
 * cancels a timer for correctness: a stale one fires late and the transition ignores it. A frame or signal while a
 * timer runs is only recorded (framed / bumped) and the timer re-arms when it fires, so pending timers stay bounded
 * however many messages come.
 *
 *   module heartbeat   <-> StreamPhase open{socket, heartbeat: quiet{framed}|pinging{seq}}; events frame / heartbeatDue
 *   module ticker      <-> StreamState.ticker {seq, bumped}; events signaled / framed / postDeleted (bump) and tick
 *   module life        <-> StreamState.life running | terminating | terminated; terminateRequested /
 *                          terminateCancelled{visibility} / teardownDue (a microtask), runInPage's order
 *                          (hidden, cancelTerminate, start) and the tab's visibility
 *   module boardFrames <-> StreamPull inflight{since}, StreamState.frames; events framed / pulled
 *   module reread      <-> StreamState.rereads; events postDeleted / reread / rereadFailed / rereadRetry
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/stream-lifecycle.qnt
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatCorrect --invariant=safety --max-samples 10000 --max-steps 30        # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatBugNoSeq --invariant=noDropByStaleTimer --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatBugTimerPerFrame --invariant=boundedTimers --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatCorrect --invariant=neverDropped --max-samples 10000 --max-steps 30  # violated by design (witness)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatCorrect --invariant=neverRearmed --max-samples 10000 --max-steps 30  # violated by design (witness)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=tickerCorrect --invariant=safety --max-samples 10000 --max-steps 30           # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=tickerBugTimerPerSignal --invariant=boundedTimers --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=tickerCorrect --invariant=neverPulled --max-samples 10000 --max-steps 30      # violated by design (witness)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeCorrect --invariant=safety --max-samples 10000 --max-steps 30             # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeBugTeardownIgnoresCancel --invariant=mountedIsLive --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeBugStartDials --invariant=noRedial --max-samples 10000 --max-steps 30     # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeBugCancelBeforeHidden --invariant=hiddenNeverDials --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeCorrect --invariant=neverRestarted --max-samples 10000 --max-steps 30     # violated by design (witness)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=framesCorrect --invariant=safety --max-samples 10000 --max-steps 30           # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=framesBugNoReapply --invariant=viewCoversDelivered --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=rereadCorrect --invariant=safety --max-samples 10000 --max-steps 30           # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=rereadBugForgetOnFail --invariant=heardIsShownWhenSettled --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=rereadCorrect --invariant=alwaysShowsDeleted --max-samples 10000 --max-steps 30 # violated by design (a dropped signal is not recovered until a reload)
 */
module heartbeat {
  /** false models a transition that takes any heartbeat timer as the current one. */
  const CHECK_SEQ: bool
  /** true models asking for a new idle timer on every frame (one more pending timer per socket message). */
  const REARM_ON_FRAME: bool

  pure val MAX_SEQ = 8
  pure val MAX_FRAMES = 6

  /** Quiet(seq, framed): framed = a frame came after the idle timer was asked for; its firing re-arms, no ping. */
  type Beat = Quiet({ seq: int, framed: bool }) | Pinging(int)
  type Phase = Open(Beat) | Dropped

  var phase: Phase
  /** Timers asked for and not fired yet, by seq; a frame does not cancel them. */
  var timers: Set[int]
  /** Environment: the socket still answers (false once it went half-open). */
  var alive: bool
  /** Ghost: the seq of the latest ping's timeout timer, and whether a drop came from another timer. */
  var pingTimer: int
  var staleDrop: bool
  var frames: int
  /** Ghost: a quiet timer fired after a frame and asked for a new one instead of pinging. */
  var sawRearm: bool
  /** Ghost: pings sent so far. */
  var pings: int

  pure def seqOf(b: Beat): int = match b { | Quiet(q) => q.seq | Pinging(s) => s }

  // --- transition() ---
  pure def onFrame(p: Phase): Phase = match p {
    | Open(b) => match b {
      | Quiet(q) => if (REARM_ON_FRAME) Open(Quiet({ seq: q.seq + 1, framed: false })) else Open(Quiet({ ...q, framed: true }))
      | Pinging(s) => Open(Quiet({ seq: s + 1, framed: false }))
    }
    | Dropped => Dropped
  }

  pure def onDue(p: Phase, seq: int): Phase = match p {
    | Open(b) =>
      if (CHECK_SEQ and seq != seqOf(b)) p
      else match b {
        | Quiet(q) => if (q.framed) Open(Quiet({ seq: q.seq + 1, framed: false })) else Open(Pinging(q.seq + 1))
        | Pinging(_) => Dropped
      }
    | Dropped => Dropped
  }

  // --- fx(): the timer a new seq asks for (scheduleHeartbeat{seq}); pinging also sends the ping ---
  pure def asked(before: Phase, after: Phase): Set[int] = match after {
    | Open(b) => match before { | Open(x) => if (seqOf(x) == seqOf(b)) Set() else Set(seqOf(b)) | Dropped => Set(seqOf(b)) }
    | Dropped => Set()
  }

  action init = all { phase' = Open(Quiet({ seq: 0, framed: false })), timers' = Set(0), alive' = true, pingTimer' = -1, staleDrop' = false, frames' = 0, sawRearm' = false, pings' = 0 }

  /** Any frame on the socket: a signal, or the auto-response pong to our ping. */
  action frame = all {
    alive,
    phase != Dropped,
    frames < MAX_FRAMES,
    val after = onFrame(phase)
    all { seqOf(match after { | Open(b) => b | Dropped => Pinging(0) }) <= MAX_SEQ, phase' = after, timers' = timers.union(asked(phase, after)) },
    alive' = alive, pingTimer' = pingTimer, staleDrop' = staleDrop, frames' = frames + 1, sawRearm' = sawRearm, pings' = pings,
  }

  /** Any pending timer fires, possibly long after a newer one was asked for. */
  action fire = {
    nondet seq = timers.oneOf()
    val after = onDue(phase, seq)
    all {
      timers.size() > 0,
      phase' = after,
      timers' = timers.exclude(Set(seq)).union(asked(phase, after)),
      pingTimer' = match after { | Open(b) => match b { | Pinging(s) => if (after != phase) s else pingTimer | Quiet(_) => pingTimer } | Dropped => pingTimer },
      staleDrop' = (staleDrop or (after == Dropped and phase != Dropped and seq != pingTimer)),
      alive' = alive, frames' = frames,
      pings' = pings + match after { | Open(b) => match b { | Pinging(_) => if (after != phase) 1 else 0 | Quiet(_) => 0 } | Dropped => 0 },
      sawRearm' = (sawRearm or match phase { | Open(b) => match b { | Quiet(q) => q.framed and seq == q.seq | Pinging(_) => false } | Dropped => false }),
    }
  }

  action goHalfOpen = all { alive, alive' = false, phase' = phase, timers' = timers, pingTimer' = pingTimer, staleDrop' = staleDrop, frames' = frames, sawRearm' = sawRearm, pings' = pings }

  action step = any { frame, fire, goHalfOpen }

  /** A socket is dropped only by the timeout of its latest ping, so a pong that came in time always saves it. */
  val noDropByStaleTimer = not(staleDrop)
  /** While open, the automaton always has a live timer: a half-open socket cannot stay open for good. */
  val openHasTimer = match phase { | Open(b) => timers.contains(seqOf(b)) | Dropped => true }
  /** Frames ask for no timers: beside the current one, only a ping's timeout (gone within 10 s) can be pending. */
  val boundedTimers = timers.size() <= pings + 1
  val safety = noDropByStaleTimer and openHasTimer and boundedTimers

  val neverDropped = phase != Dropped
  /** Witness: a frame during a quiet timer makes its firing re-arm instead of ping. */
  val neverRearmed = not(sawRearm)
}

/**
 * The periodic pull's timer (StreamState.ticker {seq, timer, bumped}): a signal, board frame or deletion notice
 * only marks the started timer bumped; its firing then asks for a new one instead of pulling. A tick of another
 * seq is stale and ignored.
 */
module ticker {
  /** true models asking for a new tick timer on every signal (one more pending timer per message). */
  const RESTART_ON_SIGNAL: bool

  pure val MAX_SIGNALS = 6
  pure val MAX_SEQ = 8

  var seq: int
  var bumped: bool
  var timers: Set[int]
  var signals: int
  var pulls: int

  action init = all { seq' = 0, bumped' = false, timers' = Set(0), signals' = 0, pulls' = 0 }

  action signal = all {
    signals < MAX_SIGNALS,
    seq < MAX_SEQ,
    signals' = signals + 1,
    if (RESTART_ON_SIGNAL) all { seq' = seq + 1, bumped' = false, timers' = timers.union(Set(seq + 1)) }
    else all { seq' = seq, bumped' = true, timers' = timers },
    pulls' = pulls,
  }

  action fire = {
    nondet t = timers.oneOf()
    all {
      timers.size() > 0,
      seq < MAX_SEQ,
      signals' = signals,
      if (t != seq) all { seq' = seq, bumped' = bumped, timers' = timers.exclude(Set(t)), pulls' = pulls }
      else all { seq' = seq + 1, bumped' = false, timers' = timers.exclude(Set(t)).union(Set(seq + 1)), pulls' = if (bumped) pulls else pulls + 1 },
    }
  }

  action step = any { signal, fire }

  /** The current seq always has a pending timer, so the periodic pull never stops. */
  val tickerHasTimer = timers.contains(seq)
  /** One pending tick timer however many signals came. */
  val boundedTimers = timers.size() <= 1
  val safety = tickerHasTimer and boundedTimers

  /** Witness: a quiet stream still pulls on the tick. */
  val neverPulled = pulls == 0
}

module life {
  /** false models a teardown microtask that tears down whatever the state is (a remount is not seen). */
  const TEARDOWN_CHECKS: bool
  /** true models start() dialling every time it is called. */
  const START_DIALS: bool
  /** true models the first runInPage: cancelTerminate (which runs fx, so the requested dial) before `hidden`. */
  const CANCEL_BEFORE_HIDDEN: bool

  type Life = Running | Terminating | Terminated

  var life: Life
  var mounted: bool
  /** Teardown microtasks scheduled and not run yet. */
  var microtasks: int
  var tabVisible: bool
  /** The automaton still asks for a dial no fx has run yet (a fresh driver, a restart). */
  var dialRequested: bool
  /** A socket or dial of this driver is alive. */
  var connected: bool
  /** Ghosts: a dial while a socket was alive (StrictMode must reuse it), a dial from a hidden tab, a restart. */
  var redialed: bool
  var dialedHidden: bool
  var restarted: bool
  var everMounted: bool

  // --- transition() ---
  pure def onTerminateRequested(l: Life): Life = if (l == Running) Terminating else l
  /** A remount: cancel a pending teardown, or start again after one (React Activity remounts after a while). */
  pure def onTerminateCancelled(_l: Life): Life = Running
  pure def onTeardownDue(l: Life): Life = if (l == Terminating or not(TEARDOWN_CHECKS)) Terminated else l

  /** The driver runs fx: a requested dial dials (and `dialed` marks it taken). */
  type Run = { dialed: bool, connected: bool }
  pure def runFx(requested: bool, wasConnected: bool): Run = { dialed: requested, connected: wasConnected or requested }

  action init = all {
    nondet visible = Set(true, false).oneOf()
    all {
      life' = Running, mounted' = false, microtasks' = 0, tabVisible' = visible,
      dialRequested' = true, connected' = false, redialed' = false, dialedHidden' = false, restarted' = false,
      everMounted' = false,
    },
  }

  /**
   * runInPage: `hidden` first when the tab is hidden (it drops a requested dial and closes the socket), then
   * cancelTerminate(visibility) (a restart after the teardown starts hidden in a hidden tab), then start().
   * Every dispatch runs fx; start() runs it once more.
   */
  action mount = all {
    not(mounted),
    val restart = life == Terminated
    // hidden (correct order): nothing to dial, no socket
    val hiddenReq = if (tabVisible) dialRequested else false
    val hiddenConn = if (tabVisible) connected else false
    // the bug: cancelTerminate first, whose fx dials before `hidden` arrives
    val early = if (CANCEL_BEFORE_HIDDEN) runFx(if (restart) true else dialRequested, connected) else { dialed: false, connected: connected }
    val req = if (CANCEL_BEFORE_HIDDEN) false else if (restart) tabVisible else hiddenReq
    val conn = if (CANCEL_BEFORE_HIDDEN) (if (tabVisible) early.connected else false) else hiddenConn
    val started = runFx(req or START_DIALS, conn)
    all {
      life' = onTerminateCancelled(life),
      dialRequested' = false,
      connected' = started.connected,
      redialed' = (redialed or (started.dialed and conn) or (early.dialed and connected)),
      dialedHidden' = (dialedHidden or ((started.dialed or early.dialed) and not(tabVisible))),
      restarted' = (restarted or restart),
      mounted' = true, microtasks' = microtasks, tabVisible' = tabVisible, everMounted' = true,
    },
  }

  /** The effect cleanup: terminate(); fx(terminating) schedules teardownDue in a microtask. */
  action unmount = all {
    mounted,
    val after = onTerminateRequested(life)
    all { life' = after, microtasks' = if (after != life) microtasks + 1 else microtasks },
    mounted' = false, tabVisible' = tabVisible, dialRequested' = dialRequested, connected' = connected,
    redialed' = redialed, dialedHidden' = dialedHidden, restarted' = restarted, everMounted' = everMounted,
  }

  action runMicrotask = all {
    microtasks > 0,
    val after = onTeardownDue(life)
    all { life' = after, connected' = if (after == Terminated) false else connected },
    microtasks' = microtasks - 1,
    mounted' = mounted, tabVisible' = tabVisible, dialRequested' = dialRequested,
    redialed' = redialed, dialedHidden' = dialedHidden, restarted' = restarted, everMounted' = everMounted,
  }

  /** visibilitychange while mounted (the listener exists only then): hidden closes, visible dials. */
  action hide = all {
    mounted, tabVisible,
    tabVisible' = false, connected' = false,
    life' = life, mounted' = mounted, microtasks' = microtasks, dialRequested' = dialRequested,
    redialed' = redialed, dialedHidden' = dialedHidden, restarted' = restarted, everMounted' = everMounted,
  }

  action show = all {
    mounted, not(tabVisible), life != Terminated,
    tabVisible' = true, connected' = true,
    life' = life, mounted' = mounted, microtasks' = microtasks, dialRequested' = dialRequested,
    redialed' = redialed, dialedHidden' = dialedHidden, restarted' = restarted, everMounted' = everMounted,
  }

  /** A tab can be hidden or shown while unmounted too; nothing listens then. */
  action flipUnmounted = all {
    not(mounted),
    tabVisible' = not(tabVisible),
    life' = life, mounted' = mounted, microtasks' = microtasks, dialRequested' = dialRequested, connected' = connected,
    redialed' = redialed, dialedHidden' = dialedHidden, restarted' = restarted, everMounted' = everMounted,
  }

  action step = any { mount, unmount, runMicrotask, hide, show, flipUnmounted }

  /** A mounted view always has a live stream. */
  val mountedIsLive = mounted implies life != Terminated
  /** Unmounted with nothing pending means released. */
  val unmountedSettles = (everMounted and not(mounted) and microtasks == 0) implies (life == Terminated and not(connected))
  /** StrictMode's mount / unmount / mount reuses the socket: no second dial while one is alive. */
  val noRedial = not(redialed)
  /** A background tab never dials (design spec §2.3: no reconnect while hidden). */
  val hiddenNeverDials = not(dialedHidden)
  val safety = mountedIsLive and unmountedSettles and noRedial and hiddenNeverDials

  val neverRestarted = not(restarted)
}

module boardFrames {
  /** false models a refetch that replaces the list and forgets the frames that came while it ran. */
  const REAPPLY: bool

  pure val MAX_VERSION = 5

  type Pull = PIdle | PInflight({ minSnap: int, since: Set[int] })

  /** The server's newest version of the row, the cache's version, frames in flight from the room. */
  var latest: int
  var view: int
  var frames: Set[int]
  var pull: Pull
  /** Ghost: the newest frame the client applied. */
  var delivered: int

  pure def max(a: int, b: int): int = if (a > b) a else b
  pure def maxOf(s: Set[int]): int = s.fold(0, (acc, v) => max(acc, v))

  // --- transition(): framed (frames += frame, inflight.since += frame) and pulled (frames += since) ---
  pure def onFramed(p: Pull, v: int): Pull = match p { | PIdle => PIdle | PInflight(f) => PInflight({ ...f, since: f.since.union(Set(v)) }) }

  action init = all { latest' = 0, view' = 0, frames' = Set(), pull' = PIdle, delivered' = 0 }

  action commit = all {
    latest < MAX_VERSION,
    latest' = latest + 1,
    frames' = frames.union(Set(latest + 1)),
    view' = view, pull' = pull, delivered' = delivered,
  }

  /** A frame reaches the client: applyFrame merges it into the cache (larger version wins). */
  action deliverFrame = {
    nondet v = frames.oneOf()
    all {
      frames.size() > 0,
      view' = max(view, v),
      pull' = onFramed(pull, v),
      delivered' = max(delivered, v),
      frames' = frames.exclude(Set(v)),
      latest' = latest,
    }
  }

  /** Open, visible, online or a tick: the automaton asks for a refetch (single flight). */
  action startRefetch = all {
    pull == PIdle,
    pull' = PInflight({ minSnap: latest, since: Set() }),
    latest' = latest, view' = view, frames' = frames, delivered' = delivered,
  }

  /** invalidateQueries resolves with a snapshot read at some point since it began; the cache is replaced. */
  action finishRefetch = all {
    match pull { | PInflight(_) => true | PIdle => false },
    val f = match pull { | PInflight(x) => x | PIdle => { minSnap: 0, since: Set() } }
    nondet snap = f.minSnap.to(latest).oneOf()
    all { view' = if (REAPPLY) max(snap, maxOf(f.since)) else snap, pull' = PIdle },
    latest' = latest, frames' = frames, delivered' = delivered,
  }

  action step = any { commit, deliverFrame, startRefetch, finishRefetch }

  /** The list never goes back behind a frame the client already applied. */
  val viewCoversDelivered = pull == PIdle implies view >= delivered
  val viewWithinLatest = view <= latest
  val safety = viewCoversDelivered and viewWithinLatest
}

module reread {
  /** true models a failed re-read that is forgotten instead of retried. */
  const FORGET_ON_FAIL: bool

  pure val POSTS = Set(1, 2, 3)

  type Step = Requested | Inflight | Waiting

  var deleted: Set[int]
  /** Deletion signals on their way to this client (the room relays each; any may be dropped). */
  var signals: Set[int]
  var rereads: int -> Step
  /** What the page shows: the posts shown as deleted. */
  var shown: Set[int]
  /** Ghost: deletions this client heard. */
  var heard: Set[int]

  // --- transition() ---
  pure def onPostDeleted(r: int -> Step, no: int): int -> Step = if (r.keys().contains(no)) r else r.put(no, Requested)

  action init = all { deleted' = Set(), signals' = Set(), rereads' = Map(), shown' = Set(), heard' = Set() }

  action deletePost = {
    nondet no = POSTS.oneOf()
    all { not(deleted.contains(no)), deleted' = deleted.union(Set(no)), signals' = signals.union(Set(no)), rereads' = rereads, shown' = shown, heard' = heard }
  }

  action deliverSignal = {
    nondet no = signals.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      signals.size() > 0,
      rereads' = onPostDeleted(rereads, no),
      heard' = heard.union(Set(no)),
      signals' = if (keep) signals else signals.exclude(Set(no)),
      deleted' = deleted, shown' = shown,
    }
  }

  action dropSignal = {
    nondet no = signals.oneOf()
    all { signals.size() > 0, signals' = signals.exclude(Set(no)), deleted' = deleted, rereads' = rereads, shown' = shown, heard' = heard }
  }

  /** The driver runs fx: rereadPost for each requested entry, then `issued` marks it inflight. */
  action driverRun = {
    nondet no = rereads.keys().oneOf()
    all {
      rereads.keys().size() > 0,
      rereads.get(no) == Requested,
      rereads' = rereads.set(no, Inflight),
      deleted' = deleted, signals' = signals, shown' = shown, heard' = heard,
    }
  }

  /** GET the post succeeds: the cache gets the server's version (deleted), and the entry is done. */
  action respond = {
    nondet no = rereads.keys().oneOf()
    all {
      rereads.keys().size() > 0,
      rereads.get(no) == Inflight,
      shown' = if (deleted.contains(no)) shown.union(Set(no)) else shown,
      rereads' = rereads.keys().exclude(Set(no)).mapBy(k => rereads.get(k)),
      deleted' = deleted, signals' = signals, heard' = heard,
    }
  }

  action rereadFails = {
    nondet no = rereads.keys().oneOf()
    all {
      rereads.keys().size() > 0,
      rereads.get(no) == Inflight,
      rereads' = if (FORGET_ON_FAIL) rereads.keys().exclude(Set(no)).mapBy(k => rereads.get(k)) else rereads.set(no, Waiting),
      deleted' = deleted, signals' = signals, shown' = shown, heard' = heard,
    }
  }

  action retry = {
    nondet no = rereads.keys().oneOf()
    all {
      rereads.keys().size() > 0,
      rereads.get(no) == Waiting,
      rereads' = rereads.set(no, Requested),
      deleted' = deleted, signals' = signals, shown' = shown, heard' = heard,
    }
  }

  action step = any { deletePost, deliverSignal, dropSignal, driverRun, respond, rereadFails, retry }

  /** A deletion this client heard is shown once its re-read settles (a failed one is retried until it works). */
  val heardIsShownWhenSettled = heard.forall(no => rereads.keys().contains(no) or shown.contains(no))
  /** Nothing is shown deleted that was not. */
  val shownOnlyDeleted = shown.subseteq(deleted)
  val safety = heardIsShownWhenSettled and shownOnlyDeleted

  /** Not claimed: a dropped signal leaves the post until the page is read again (violated by design). */
  val alwaysShowsDeleted = (signals.size() == 0 and rereads.keys().size() == 0) implies deleted.subseteq(shown)
}

module heartbeatCorrect {
  import heartbeat(CHECK_SEQ = true, REARM_ON_FRAME = false).*
}

module heartbeatBugNoSeq {
  import heartbeat(CHECK_SEQ = false, REARM_ON_FRAME = false).*
}

module heartbeatBugTimerPerFrame {
  import heartbeat(CHECK_SEQ = true, REARM_ON_FRAME = true).*
}

module tickerCorrect {
  import ticker(RESTART_ON_SIGNAL = false).*
}

module tickerBugTimerPerSignal {
  import ticker(RESTART_ON_SIGNAL = true).*
}

module lifeCorrect {
  import life(TEARDOWN_CHECKS = true, START_DIALS = false, CANCEL_BEFORE_HIDDEN = false).*
}

module lifeBugTeardownIgnoresCancel {
  import life(TEARDOWN_CHECKS = false, START_DIALS = false, CANCEL_BEFORE_HIDDEN = false).*
}

module lifeBugStartDials {
  import life(TEARDOWN_CHECKS = true, START_DIALS = true, CANCEL_BEFORE_HIDDEN = false).*
}

module lifeBugCancelBeforeHidden {
  import life(TEARDOWN_CHECKS = true, START_DIALS = false, CANCEL_BEFORE_HIDDEN = true).*
}

module framesCorrect {
  import boardFrames(REAPPLY = true).*
}

module framesBugNoReapply {
  import boardFrames(REAPPLY = false).*
}

module rereadCorrect {
  import reread(FORGET_ON_FAIL = false).*
}

module rereadBugForgetOnFail {
  import reread(FORGET_ON_FAIL = true).*
}
