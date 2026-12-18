// -*- mode: Bluespec; -*-
/**
 * The stream automaton's own timers and lifecycle (packages/domain/src/thread-stream.ts), beside the catch-up
 * in realtime-catchup.qnt. That spec abstracts the heartbeat as `halfOpenCloses` (the client finally drops a
 * socket the room lost); this one models how the drop is decided, plus the other state the driver used to hold
 * outside the automaton: the periodic tick, the StrictMode teardown, the board frames that arrive while the
 * list is refetched, and the re-read of a deleted post.
 *
 * Every timer the automaton asks for carries a sequence number (and the heartbeat its socket). The driver never
 * cancels a timer for correctness: a stale one fires late and the transition ignores it.
 *
 *   module heartbeat   <-> StreamPhase open{socket, heartbeat: quiet|pinging{seq}}; events frame / heartbeatDue
 *   module life        <-> StreamState.life running | terminating | terminated; terminateRequested /
 *                          terminateCancelled / teardownDue (a microtask) and the driver's start
 *   module boardFrames <-> StreamPull inflight{since}, StreamState.frames; events framed / pulled
 *   module reread      <-> StreamState.rereads; events postDeleted / reread / rereadFailed / rereadRetry
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/stream-lifecycle.qnt
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatCorrect --invariant=safety --max-samples 10000 --max-steps 30        # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatBugNoSeq --invariant=noDropByStaleTimer --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=heartbeatCorrect --invariant=neverDropped --max-samples 10000 --max-steps 30  # violated by design (witness)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeCorrect --invariant=safety --max-samples 10000 --max-steps 30             # holds
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeBugTeardownIgnoresCancel --invariant=mountedIsLive --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/stream-lifecycle.qnt --main=lifeBugStartDials --invariant=oneDialPerLife --max-samples 10000 --max-steps 30 # violated (bug instance)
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

  pure val MAX_SEQ = 8

  type Beat = Quiet(int) | Pinging(int)
  type Phase = Open(Beat) | Dropped

  var phase: Phase
  /** Timers asked for and not fired yet, by seq; a frame does not cancel them. */
  var timers: Set[int]
  /** Environment: the socket still answers (false once it went half-open). */
  var alive: bool
  /** Ghost: the seq of the latest ping's timeout timer, and whether a drop came from another timer. */
  var pingTimer: int
  var staleDrop: bool

  pure def seqOf(b: Beat): int = match b { | Quiet(s) => s | Pinging(s) => s }

  // --- transition() ---
  pure def onFrame(p: Phase): Phase = match p { | Open(b) => Open(Quiet(seqOf(b) + 1)) | Dropped => Dropped }

  pure def onDue(p: Phase, seq: int): Phase = match p {
    | Open(b) =>
      if (CHECK_SEQ and seq != seqOf(b)) p
      else match b { | Quiet(s) => Open(Pinging(s + 1)) | Pinging(_) => Dropped }
    | Dropped => Dropped
  }

  // --- fx(): the timer the new state asks for (scheduleHeartbeat{seq}); pinging also sends the ping ---
  pure def timerOf(p: Phase): Set[int] = match p { | Open(b) => Set(seqOf(b)) | Dropped => Set() }

  action init = all { phase' = Open(Quiet(0)), timers' = Set(0), alive' = true, pingTimer' = -1, staleDrop' = false }

  /** Any frame on the socket: a signal, or the auto-response pong to our ping. */
  action frame = all {
    alive,
    phase != Dropped,
    val after = onFrame(phase)
    all { seqOf(match after { | Open(b) => b | Dropped => Quiet(0) }) <= MAX_SEQ, phase' = after, timers' = timers.union(timerOf(after)) },
    alive' = alive, pingTimer' = pingTimer, staleDrop' = staleDrop,
  }

  /** Any pending timer fires, possibly long after a newer one was asked for. */
  action fire = {
    nondet seq = timers.oneOf()
    val after = onDue(phase, seq)
    all {
      timers.size() > 0,
      phase' = after,
      timers' = timers.exclude(Set(seq)).union(if (after != phase) timerOf(after) else Set()),
      pingTimer' = match after { | Open(b) => match b { | Pinging(s) => if (after != phase) s else pingTimer | Quiet(_) => pingTimer } | Dropped => pingTimer },
      staleDrop' = (staleDrop or (after == Dropped and phase != Dropped and seq != pingTimer)),
      alive' = alive,
    }
  }

  action goHalfOpen = all { alive, alive' = false, phase' = phase, timers' = timers, pingTimer' = pingTimer, staleDrop' = staleDrop }

  action step = any { frame, fire, goHalfOpen }

  /** A socket is dropped only by the timeout of its latest ping, so a pong that came in time always saves it. */
  val noDropByStaleTimer = not(staleDrop)
  /** While open, the automaton always has a live timer: a half-open socket cannot stay open for good. */
  val openHasTimer = match phase { | Open(b) => timers.contains(seqOf(b)) | Dropped => true }
  val safety = noDropByStaleTimer and openHasTimer

  val neverDropped = phase != Dropped
}

module life {
  /** false models a teardown microtask that tears down whatever the state is (a remount is not seen). */
  const TEARDOWN_CHECKS: bool
  /** true models start() dialling every time it is called. */
  const START_DIALS: bool

  type Life = Running | Terminating | Terminated

  var life: Life
  var mounted: bool
  /** Teardown microtasks scheduled and not run yet. */
  var microtasks: int
  /** Dials since the stream last (re)started; a dial is requested by the automaton, not by start(). */
  var dials: int
  var restarted: bool

  // --- transition() ---
  pure def onTerminateRequested(l: Life): Life = if (l == Running) Terminating else l
  /** A remount: cancel a pending teardown, or start again after one (React Activity remounts after a while). */
  pure def onTerminateCancelled(_l: Life): Life = Running
  pure def onTeardownDue(l: Life): Life = if (l == Terminating or not(TEARDOWN_CHECKS)) Terminated else l

  action init = all { life' = Running, mounted' = true, microtasks' = 0, dials' = 1, restarted' = false }

  /** The effect cleanup: terminate(); fx(terminating) schedules teardownDue in a microtask. */
  action unmount = all {
    mounted,
    val after = onTerminateRequested(life)
    all { life' = after, microtasks' = if (after != life) microtasks + 1 else microtasks },
    mounted' = false, dials' = dials, restarted' = restarted,
  }

  /** The effect again (StrictMode, Activity): cancelTerminate() then start(). */
  action mount = all {
    not(mounted),
    val after = onTerminateCancelled(life)
    all {
      life' = after,
      dials' = if (life == Terminated) 1 else if (START_DIALS) dials + 1 else dials,
      restarted' = (restarted or life == Terminated),
    },
    mounted' = true, microtasks' = microtasks,
  }

  action runMicrotask = all {
    microtasks > 0,
    life' = onTeardownDue(life),
    microtasks' = microtasks - 1,
    mounted' = mounted, dials' = dials, restarted' = restarted,
  }

  action step = any { unmount, mount, runMicrotask }

  /** A mounted view always has a live stream. */
  val mountedIsLive = mounted implies life != Terminated
  /** Unmounted with nothing pending means released. */
  val unmountedSettles = (not(mounted) and microtasks == 0) implies life == Terminated
  /** StrictMode's mount / unmount / mount reuses the socket: one dial per life. */
  val oneDialPerLife = dials <= 1
  val safety = mountedIsLive and unmountedSettles and oneDialPerLife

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
  import heartbeat(CHECK_SEQ = true).*
}

module heartbeatBugNoSeq {
  import heartbeat(CHECK_SEQ = false).*
}

module lifeCorrect {
  import life(TEARDOWN_CHECKS = true, START_DIALS = false).*
}

module lifeBugTeardownIgnoresCancel {
  import life(TEARDOWN_CHECKS = false, START_DIALS = false).*
}

module lifeBugStartDials {
  import life(TEARDOWN_CHECKS = true, START_DIALS = true).*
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
