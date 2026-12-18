// -*- mode: Bluespec; -*-
/**
 * The Cron's walk over an R2 prefix (bodies/, files/) (design spec §5; apps/web/src/server/services/sweep/prefix-walk.ts).
 *
 * R2 lists keys in order, a page at a time after `startAfter`. One Cron run lists at most MAX_PAGES pages from where
 * the last run stopped (the mark in D1 sweep_marks), settles every listed object (the per-object automaton decides
 * whether to delete it), and writes the mark: the last key it listed, or nothing once the listing ran out, so the
 * next run starts from the first key again. Objects come and go at any time. The run's cursor, page count and
 * failures live in the walk's state, not in the driver. A run whose mark read, listing or mark write fails stops
 * without moving the mark and the next run resumes from it; the visiting bound counts finished runs only (a run
 * that keeps failing cannot visit anything).
 *
 * Mirrors prefix-walk.ts 1:1:
 *   Walk variants                      <-> PrefixWalk (reading / listing / settling / marking; Idle = finished or failed)
 *   markRead / listed / settled / marked <-> transition() cases markRead / listed / settled / marked
 *   storageFails                       <-> transition() case storageFailed (reading / listing / settling / marking → failed)
 *   startRun                           <-> the driver's start(limits)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/prefix-walk.qnt
 *   mise exec -- quint run specs/prefix-walk.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 80       # holds
 *   mise exec -- quint run specs/prefix-walk.qnt --main=bugNoWrap --invariant=visitedWithinBound --max-samples 10000 --max-steps 80   # violated (bug instance)
 *   mise exec -- quint run specs/prefix-walk.qnt --main=correct --invariant=neverWrapped --max-samples 10000 --max-steps 80  # violated by design (witness)
 *   mise exec -- quint run specs/prefix-walk.qnt --main=correct --invariant=neverStoppedAtPageLimit --max-samples 10000 --max-steps 80   # violated by design (witness)
 *   mise exec -- quint run specs/prefix-walk.qnt --main=correct --invariant=neverFailed --max-samples 10000 --max-steps 80              # violated by design (witness)
 */
module prefixWalk {
  /** false models a walk that writes its last key at the end of the listing instead of clearing the mark. */
  const WRAP: bool

  pure val UNIVERSE = 1.to(6)
  pure val PAGE = 2
  pure val MAX_PAGES = 2
  /** Runs a present key may be missed in a row: one whole cycle, |UNIVERSE| / (PAGE * MAX_PAGES) rounded up (1 does not hold). */
  pure val BOUND = 2
  /** 0 stands for "no key" (no mark, or start from the first key). */
  pure val NONE = 0

  type Walk =
    | Idle
    | Reading
    | Listing({ after: int, page: int })
    | Settling({ after: int, page: int, keys: Set[int], more: bool })
    | Marking(int)

  var walk: Walk
  var bucket: Set[int]
  var mark: int
  /** Ghost: keys this run listed (and settled). */
  var visited: Set[int]
  /** Ghost: finished runs in a row that did not visit the key. */
  var runsSince: int -> int
  var sawWrap: bool
  var sawPageLimit: bool
  /** Ghost: the mark the last finished run wrote. */
  var finishedMark: int
  var sawFailure: bool

  pure def maxOf(s: Set[int], dflt: int): int = s.fold(dflt, (acc, k) => if (k > acc) k else acc)

  /** R2's list(startAfter, PAGE) over the bucket: the PAGE smallest keys above `after`, and whether more remain. */
  pure def pageOf(bucket: Set[int], after: int): { keys: Set[int], more: bool } = {
    val above = bucket.filter(k => k > after)
    val first = above.filter(k => above.filter(j => j < k).size() < PAGE)
    { keys: first, more: above.size() > PAGE }
  }

  // --- transition() ---
  pure def onSettled(s: { after: int, page: int, keys: Set[int], more: bool }): Walk = {
    val last = maxOf(s.keys, s.after)
    if (not(s.more)) { if (WRAP) Marking(NONE) else Marking(last) }
    else if (s.page >= MAX_PAGES) Marking(last)
    else Listing({ after: last, page: s.page + 1 })
  }

  action init = all {
    walk' = Idle,
    bucket' = Set(1, 3, 5),
    mark' = NONE,
    visited' = Set(),
    runsSince' = UNIVERSE.mapBy(_ => 0),
    sawWrap' = false,
    sawPageLimit' = false,
    finishedMark' = NONE,
    sawFailure' = false,
  }

  action unchangedGhosts = all {
    visited' = visited, runsSince' = runsSince, sawWrap' = sawWrap, sawPageLimit' = sawPageLimit, finishedMark' = finishedMark, sawFailure' = sawFailure,
  }

  /** Objects come and go whenever (uploads, sweeps, the lifecycle's own deletes). */
  action churn = {
    nondet k = UNIVERSE.oneOf()
    all {
      if (bucket.contains(k)) bucket' = bucket.exclude(Set(k))
      else bucket' = bucket.union(Set(k)),
      runsSince' = if (bucket.contains(k)) runsSince else runsSince.set(k, 0),
      walk' = walk, mark' = mark, visited' = visited, sawWrap' = sawWrap, sawPageLimit' = sawPageLimit, finishedMark' = finishedMark, sawFailure' = sawFailure,
    }
  }

  action startRun = all {
    walk == Idle,
    walk' = Reading,
    visited' = Set(),
    bucket' = bucket, mark' = mark, runsSince' = runsSince, sawWrap' = sawWrap, sawPageLimit' = sawPageLimit, finishedMark' = finishedMark, sawFailure' = sawFailure,
  }

  /** fx(reading) = readMark. */
  action readMark = all {
    walk == Reading,
    walk' = Listing({ after: mark, page: 1 }),
    bucket' = bucket, mark' = mark, unchangedGhosts,
  }

  /** fx(listing) = list(after, PAGE). */
  action list = all {
    match walk { | Listing(_) => true | _ => false },
    val l = match walk { | Listing(x) => x | _ => { after: NONE, page: 0 } }
    val p = pageOf(bucket, l.after)
    walk' = Settling({ after: l.after, page: l.page, keys: p.keys, more: p.more }),
    bucket' = bucket, mark' = mark, unchangedGhosts,
  }

  /** fx(settling) = settle every listed object (the object automaton deletes or keeps it). */
  action settle = all {
    match walk { | Settling(_) => true | _ => false },
    val s = match walk { | Settling(x) => x | _ => { after: NONE, page: 0, keys: Set(), more: false } }
    val nextWalk = onSettled(s)
    all {
      walk' = nextWalk,
      visited' = visited.union(s.keys),
      sawWrap' = (sawWrap or nextWalk == Marking(NONE)),
      sawPageLimit' = (sawPageLimit or (s.more and s.page >= MAX_PAGES)),
      bucket' = bucket, mark' = mark, runsSince' = runsSince, finishedMark' = finishedMark, sawFailure' = sawFailure,
    }
  }

  /** fx(marking) = writeMark; the run is over. */
  action writeMark = all {
    match walk { | Marking(_) => true | _ => false },
    val m = match walk { | Marking(x) => x | _ => NONE }
    all {
      walk' = Idle,
      mark' = m,
      runsSince' = UNIVERSE.mapBy(k => if (visited.contains(k) or not(bucket.contains(k))) 0 else runsSince.get(k) + 1),
      finishedMark' = m,
      bucket' = bucket, visited' = visited, sawWrap' = sawWrap, sawPageLimit' = sawPageLimit, sawFailure' = sawFailure,
    }
  }

  /** D1 or R2 failed while reading the mark, listing, reading a page's owners, or writing the mark: the run ends, the mark stays. */
  action storageFails = all {
    match walk { | Reading => true | Listing(_) => true | Settling(_) => true | Marking(_) => true | _ => false },
    walk' = Idle,
    sawFailure' = true,
    bucket' = bucket, mark' = mark, visited' = visited, runsSince' = runsSince, sawWrap' = sawWrap, sawPageLimit' = sawPageLimit, finishedMark' = finishedMark,
  }

  action step = any { churn, startRun, readMark, list, settle, writeMark, storageFails }

  // --- invariants ---
  /** One run lists at most MAX_PAGES pages. */
  val pagesBounded = match walk {
    | Listing(l) => l.page <= MAX_PAGES
    | Settling(s) => s.page <= MAX_PAGES
    | _ => true
  }
  /** The mark is a key or none; the next run lists only keys after it. */
  val markIsKeyOrNone = mark == NONE or UNIVERSE.contains(mark)
  /** Every present key is visited again within a bounded number of runs. */
  val visitedWithinBound = bucket.forall(k => runsSince.get(k) <= BOUND)
  /** Only a finished run moves the mark; a failed one leaves it for the next run. */
  val markFromFinishedRuns = mark == finishedMark
  val safety = pagesBounded and markIsKeyOrNone and visitedWithinBound and markFromFinishedRuns

  // --- reachability witnesses (violated by design) ---
  val neverWrapped = not(sawWrap)
  val neverStoppedAtPageLimit = not(sawPageLimit)
  val neverFailed = not(sawFailure)
}

module correct {
  import prefixWalk(WRAP = true).*
}

module bugNoWrap {
  import prefixWalk(WRAP = false).*
}
