// -*- mode: Bluespec; -*-
/**
 * Thread view, oldest first: which posts are loaded, and the paging automaton that reads the gaps (design spec §2.3,
 * §9; docs/superpowers/plans/2026-12-19-thread-asc.md). The follow / scroll side is specs/thread-follow.qnt.
 *
 * The page opens with the head read (posts 1..HEAD from >>1) and the thread's end S (its postCount then). The stream
 * pulls `after=lastSeenNo` from S, appending every post after S. Everything missing in 1..end, end = max(S, newest
 * loaded), is a gap marker. Range reads fill gaps: forward (`after=from-1&until=to`, ascending), backward (`before=to+1`
 * descending, or the tail when the gap is trailing), latest (the tail, for Latest) and at (`after=N-1&until=to` from
 * the gap holding post N, for a >>N jump or a #res-N link to a post not loaded). Range reads go through one
 * paging automaton: single flight; a reader press while loading is queued (the newest press wins); an automatic
 * forward read (the marker scrolled into view) is dropped while loading or after a failure, so a failing read never
 * retries by itself. Requests are intents; the window is computed from the loaded posts when the read starts.
 *
 * Mirrors apps/web/src/features/thread/paging.ts 1:1:
 *   Paging variants <-> PagingState (idle / loading{request, issued, queued} / failed{request})
 *   transition()    <-> transition(); fx() <-> fx() (loading, not issued -> fetch{request})
 *   windowOf()      <-> rangeWindow() in cache.ts; gaps <-> threadItems()
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-ranges.qnt
 *   mise exec -- quint run specs/thread-ranges.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                   # holds
 *   mise exec -- quint run specs/thread-ranges.qnt --main=bugPullFromLoaded --invariant=pullsAfterEnd --max-samples 10000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=bugUnboundedForward --invariant=forwardStaysInGap --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=bugAutoRetry --invariant=noAutoRetry --max-samples 10000 --max-steps 30          # violated (bug instance)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=bugDropPress --invariant=pressesServed --max-samples 10000 --max-steps 30         # violated (bug instance)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=bugAtFromGapStart --invariant=atReadsTarget --max-samples 10000 --max-steps 30    # violated (bug instance)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=correct --invariant=neverGapClosed --max-samples 10000 --max-steps 30            # violated by design (witness)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=correct --invariant=neverTailWithGap --max-samples 10000 --max-steps 30          # violated by design (witness)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=correct --invariant=neverQueued --max-samples 10000 --max-steps 30               # violated by design (witness)
 *   mise exec -- quint run specs/thread-ranges.qnt --main=correct --invariant=neverAtLoaded --max-samples 10000 --max-steps 30             # violated by design (witness)
 */
module threadRanges {
  /** true models a stream that starts pulling at the newest loaded post instead of the thread's end S. */
  const PULL_FROM_LOADED: bool
  /** true models a forward gap read without `until`: it runs past the gap into what is already loaded. */
  const UNBOUNDED_FORWARD: bool
  /** true models a paging automaton that starts an automatic read after a failure. */
  const AUTO_RETRY: bool
  /** true models a paging automaton that drops a reader press while a read is in flight. */
  const DROP_PRESS: bool
  /** true models a jump read that starts at its gap's start (a forward read): a target deeper in the gap stays unloaded. */
  const AT_FROM_GAP_START: bool

  type Request = Forward | Backward | Latest | At
  type Origin = Reader | Auto
  type Queued = QNone | QRequest(Request)
  type Paging = Idle | Loading({ request: Request, issued: bool, queued: Queued }) | Failed(Request)
  type Event = Requested({ request: Request, origin: Origin }) | Issued | Loaded | ReadFailed

  pure val S = 6
  pure val HEAD = 2
  pure val PAGE = 2
  pure val MAX_POSTS = 9
  /** The post a jump points at: inside the gap after the head page, not at its start. */
  pure val TARGET = 5

  var committed: int
  var loaded: Set[int]
  var lastSeen: int
  var paging: Paging
  /** Ghosts: a pull read a post at or below S; a forward read returned a post outside its gap. */
  var pulledBelowEnd: bool
  var forwardOutside: bool
  /** Ghosts: an automatic read started after a failure; a reader press was neither started nor queued. */
  var autoRetried: bool
  var pressLost: bool
  /** Ghosts (witnesses). */
  var gapClosed: bool
  var tailWithGap: bool
  var queuedOnce: bool
  /** Ghost: a jump read answered and its target is still not loaded. Ghost (witness): a jump read loaded its target. */
  var atMissed: bool
  var atLoaded: bool

  // --- transition() ---
  pure def start(r: Request): Paging = Loading({ request: r, issued: false, queued: QNone })

  pure def onRequested(p: Paging, r: Request, o: Origin): Paging = match p {
    | Idle => start(r)
    | Loading(l) => if (o == Reader and not(DROP_PRESS)) Loading({ ...l, queued: QRequest(r) }) else p
    | Failed(_) => if (o == Reader or AUTO_RETRY) start(r) else p
  }

  pure def afterRead(l: { request: Request, issued: bool, queued: Queued }): Paging = match l.queued {
    | QNone => Idle
    | QRequest(r) => start(r)
  }

  pure def transition(p: Paging, e: Event): Paging = match e {
    | Requested(q) => onRequested(p, q.request, q.origin)
    | Issued => match p { | Loading(l) => Loading({ ...l, issued: true }) | _ => p }
    | Loaded => match p { | Loading(l) => afterRead(l) | _ => p }
    | ReadFailed => match p { | Loading(l) => match l.queued { | QNone => Failed(l.request) | QRequest(r) => start(r) } | _ => p }
  }

  // --- fx() ---
  pure def wantsFetch(p: Paging): bool = match p { | Loading(l) => not(l.issued) | _ => false }
  pure def drive(p: Paging, e: Event): Paging = {
    val n = transition(p, e)
    if (wantsFetch(n)) transition(n, Issued) else n
  }
  pure def isLoading(p: Paging): bool = match p { | Loading(_) => true | _ => false }
  pure def isFailed(p: Paging): bool = match p { | Failed(_) => true | _ => false }
  pure def current(p: Paging): Request = match p { | Loading(l) => l.request | Failed(r) => r | Idle => Latest }

  // --- the loaded posts (cache.ts) ---
  pure def maxOf(s: Set[int]): int = s.fold(0, (a, b) => if (b > a) b else a)
  pure def minOf(s: Set[int], dflt: int): int = s.fold(dflt, (a, b) => if (b < a) b else a)
  def end: int = if (maxOf(loaded) > S) maxOf(loaded) else S
  def missing: Set[int] = 1.to(end).filter(n => not(loaded.contains(n)))
  def firstFrom: int = minOf(missing, end + 1)
  def firstTo: int = minOf(loaded.filter(n => n > firstFrom), end + 1) - 1
  def lastTo: int = maxOf(missing)
  def lastFrom: int = maxOf(loaded.filter(n => n < lastTo)) + 1
  def trailing: bool = lastTo == end
  def posts(lo: int, hi: int): Set[int] = if (lo > hi) Set() else lo.to(hi).filter(n => n >= 1 and n <= committed)
  def tailPosts: Set[int] = posts(committed - PAGE + 1, committed)
  def lesser(a: int, b: int): int = if (a < b) a else b
  /** The gap holding TARGET: from the post after the last loaded one below it, to the one before the next above it. */
  def targetFrom: int = maxOf(loaded.filter(n => n < TARGET)) + 1
  def targetTo: int = minOf(loaded.filter(n => n > TARGET), end + 1) - 1
  def atPosts: Set[int] = {
    val lo = if (AT_FROM_GAP_START) targetFrom else TARGET
    posts(lo, lesser(lo + PAGE - 1, targetTo))
  }

  /** windowOf + the read: the posts a request returns now (nothing when its gap is gone). */
  def readOf(r: Request): Set[int] = match r {
    | Forward => if (missing == Set()) Set() else posts(firstFrom, if (UNBOUNDED_FORWARD) firstFrom + PAGE - 1 else { if (firstFrom + PAGE - 1 < firstTo) firstFrom + PAGE - 1 else firstTo })
    | Backward => if (missing == Set()) Set() else if (trailing) tailPosts else posts(lastTo - PAGE + 1, lastTo)
    | Latest => tailPosts
    | At => if (loaded.contains(TARGET) or TARGET > end) Set() else atPosts
  }

  action keepGhosts = all {
    pulledBelowEnd' = pulledBelowEnd, forwardOutside' = forwardOutside, autoRetried' = autoRetried, pressLost' = pressLost,
    gapClosed' = gapClosed, tailWithGap' = tailWithGap, queuedOnce' = queuedOnce, atMissed' = atMissed, atLoaded' = atLoaded,
  }

  action init = all {
    committed' = S,
    loaded' = 1.to(HEAD),
    lastSeen' = if (PULL_FROM_LOADED) HEAD else S,
    paging' = Idle,
    pulledBelowEnd' = false, forwardOutside' = false, autoRetried' = false, pressLost' = false,
    gapClosed' = false, tailWithGap' = false, queuedOnce' = false, atMissed' = false, atLoaded' = false,
  }

  /** A bot posts. */
  action postCommitted = all {
    committed < MAX_POSTS,
    committed' = committed + 1,
    loaded' = loaded, lastSeen' = lastSeen, paging' = paging, keepGhosts,
  }

  /** The stream pulls `after=lastSeen` (up to a page) and appends it. */
  action pull = all {
    lastSeen < committed,
    val got = posts(lastSeen + 1, lastSeen + PAGE)
    all {
      loaded' = loaded.union(got),
      lastSeen' = maxOf(got),
      pulledBelowEnd' = (pulledBelowEnd or got.exists(n => n <= S)),
    },
    committed' = committed, paging' = paging,
    forwardOutside' = forwardOutside, autoRetried' = autoRetried, pressLost' = pressLost, gapClosed' = gapClosed, tailWithGap' = tailWithGap, queuedOnce' = queuedOnce,
    atMissed' = atMissed, atLoaded' = atLoaded,
  }

  /** The reader presses a gap button or Latest; or the gap marker comes into view (automatic forward). */
  action request(r: Request, o: Origin): bool = all {
    o == Reader or r == Forward,
    val n = drive(paging, Requested({ request: r, origin: o }))
    all {
      paging' = n,
      autoRetried' = (autoRetried or (o == Auto and isFailed(paging) and isLoading(n))),
      pressLost' = (pressLost or (o == Reader and n == paging and not(match paging { | Loading(l) => l.queued == QRequest(r) | _ => false }))),
      queuedOnce' = (queuedOnce or (isLoading(paging) and match n { | Loading(l) => l.queued != QNone | _ => false })),
    },
    committed' = committed, loaded' = loaded, lastSeen' = lastSeen,
    pulledBelowEnd' = pulledBelowEnd, forwardOutside' = forwardOutside, gapClosed' = gapClosed, tailWithGap' = tailWithGap,
    atMissed' = atMissed, atLoaded' = atLoaded,
  }

  /** The read in flight answers: its posts are merged by no, then `loaded`. */
  action readLoads = all {
    isLoading(paging),
    val r = current(paging)
    val got = readOf(r)
    val after = loaded.union(got)
    all {
      loaded' = after,
      paging' = drive(paging, Loaded),
      forwardOutside' = (forwardOutside or (r == Forward and got.exists(n => loaded.contains(n)))),
      gapClosed' = (gapClosed or (missing != Set() and 1.to(end).forall(n => after.contains(n)))),
      tailWithGap' = (tailWithGap or (r == Latest and 1.to(maxOf(after)).exists(n => not(after.contains(n))))),
      atMissed' = (atMissed or (r == At and TARGET <= end and not(after.contains(TARGET)))),
      atLoaded' = (atLoaded or (r == At and not(loaded.contains(TARGET)) and after.contains(TARGET))),
    },
    committed' = committed, lastSeen' = lastSeen,
    pulledBelowEnd' = pulledBelowEnd, autoRetried' = autoRetried, pressLost' = pressLost, queuedOnce' = queuedOnce,
  }

  action readFails = all {
    isLoading(paging),
    paging' = drive(paging, ReadFailed),
    committed' = committed, loaded' = loaded, lastSeen' = lastSeen, keepGhosts,
  }

  action step = any {
    postCommitted, pull, readLoads, readFails,
    request(Forward, Reader), request(Backward, Reader), request(Latest, Reader), request(At, Reader), request(Forward, Auto),
  }

  // --- invariants ---
  /** The stream reads only posts after the thread's end S (the middle of a long thread is not new). */
  val pullsAfterEnd = not(pulledBelowEnd)
  /** A forward gap read returns only posts of its gap (`until` bounds it). */
  val forwardStaysInGap = not(forwardOutside)
  /** A failed read never starts again by itself. */
  val noAutoRetry = not(autoRetried)
  /** A reader press starts a read or waits as the queued one. */
  val pressesServed = not(pressLost)
  /** One read in flight, and its fetch effect is issued once. */
  val fetchRunsOnce = not(wantsFetch(paging))
  /** What is loaded exists on the server; every no up to the end is loaded or in a gap marker. */
  val loadedCommitted = loaded.forall(n => n >= 1 and n <= committed)
  val gapsExact = 1.to(end).forall(n => loaded.contains(n) or missing.contains(n))
  /** A jump read loads the post it points at (the window starts at N, not at its gap's start). */
  val atReadsTarget = not(atMissed)
  val safety = pullsAfterEnd and forwardStaysInGap and noAutoRetry and pressesServed and fetchRunsOnce and loadedCommitted and gapsExact and atReadsTarget

  // --- reachability witnesses (violated by design) ---
  val neverGapClosed = not(gapClosed)
  val neverTailWithGap = not(tailWithGap)
  val neverQueued = not(queuedOnce)
  val neverAtLoaded = not(atLoaded)
}

module correct {
  import threadRanges(PULL_FROM_LOADED = false, UNBOUNDED_FORWARD = false, AUTO_RETRY = false, DROP_PRESS = false, AT_FROM_GAP_START = false).*
}

module bugPullFromLoaded {
  import threadRanges(PULL_FROM_LOADED = true, UNBOUNDED_FORWARD = false, AUTO_RETRY = false, DROP_PRESS = false, AT_FROM_GAP_START = false).*
}

module bugUnboundedForward {
  import threadRanges(PULL_FROM_LOADED = false, UNBOUNDED_FORWARD = true, AUTO_RETRY = false, DROP_PRESS = false, AT_FROM_GAP_START = false).*
}

module bugAutoRetry {
  import threadRanges(PULL_FROM_LOADED = false, UNBOUNDED_FORWARD = false, AUTO_RETRY = true, DROP_PRESS = false, AT_FROM_GAP_START = false).*
}

module bugDropPress {
  import threadRanges(PULL_FROM_LOADED = false, UNBOUNDED_FORWARD = false, AUTO_RETRY = false, DROP_PRESS = true, AT_FROM_GAP_START = false).*
}

module bugAtFromGapStart {
  import threadRanges(PULL_FROM_LOADED = false, UNBOUNDED_FORWARD = false, AUTO_RETRY = false, DROP_PRESS = false, AT_FROM_GAP_START = true).*
}
