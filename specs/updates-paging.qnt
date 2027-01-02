// -*- mode: Bluespec; -*-
/**
 * get_updates paging with a thread limit, exclude_own and summary (plans docs/superpowers/plans/2026-12-19-order-limit.md
 * and 2026-12-27-get-updates-exclude-own.md).
 *
 * One reader calls get_updates(since, limit) again and again while writers append posts. The server reads the posts
 * after `since` in seq order, at most PAGE_POSTS of them (one D1 batch: the rows and max(seq) agree), keeps the rows
 * up to, not including, the first row of the (limit + 1)-th thread (services/thread/window.ts `cutToThreads`), and
 * answers `next_since`:
 *   - cut by the thread limit: the seq of the last row it kept (`nextSinceOf`)
 *   - a full page of posts: the seq of its last row (`nextSeqOf`)
 *   - otherwise: the snapshot's max(seq)
 * Every post must reach the reader exactly once, in seq order, however the calls and the writes interleave.
 *
 * exclude_own (kept in `since` once given, so it only ever turns on): a thread whose kept rows are all the reader's own
 * is left out of the answer, and only the other threads count towards the limit. The position is worked out from the
 * rows before anything is left out. summary answers counts and no next_since, so the reader stays where it was.
 *
 * Reader automaton (the client loop; the server is stateless): Waiting(since) --Answered{rows, next}--> Waiting(next),
 * Waiting(since) --Summarised--> Waiting(since).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/updates-paging.qnt
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=exactlyOnce --max-samples 5000 --max-steps 16              # holds
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=onlyOwnLeftOut --max-samples 5000 --max-steps 16           # holds
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=noOwnThreads --max-samples 5000 --max-steps 16             # holds
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=cutHasNews --max-samples 5000 --max-steps 16               # holds
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=leftOutWhole --max-samples 5000 --max-steps 16             # holds
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugCutToMax --invariant=exactlyOnce --max-samples 5000 --max-steps 16          # violated (bug instance)
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugKeepExtraRow --invariant=exactlyOnce --max-samples 5000 --max-steps 16      # violated (bug instance)
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugLeaveOutFirst --invariant=exactlyOnce --max-samples 5000 --max-steps 16     # violated (bug instance: the page looks short, so next_since jumps)
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugCountOwnThreads --invariant=cutHasNews --max-samples 5000 --max-steps 16    # violated (bug instance: an empty answer that says there is more)
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugLeaveOutPosts --invariant=leftOutWhole --max-samples 5000 --max-steps 16    # violated (bug instance: own posts are missing from a thread somebody else wrote in)
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugSummaryMoves --invariant=exactlyOnce --max-samples 5000 --max-steps 16      # violated (bug instance)
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=neverCut --max-samples 5000 --max-steps 16                 # violated by design (witness)
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=neverFullPage --max-samples 5000 --max-steps 16            # violated by design (witness)
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=neverLeftOut --max-samples 5000 --max-steps 16             # violated by design (witness)
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=neverOwnBesideOthers --max-samples 5000 --max-steps 16     # violated by design (witness)
 */
module updatesPaging {
  /** true models a cut answer that still continues at max(seq), skipping the rows it left out. */
  const CUT_TO_MAX: bool
  /** true models a cut that keeps the first row of the extra thread but continues before it. */
  const KEEP_EXTRA_ROW: bool
  /** true models leaving the own threads out before the position is worked out. */
  const LEAVE_OUT_FIRST: bool
  /** true models a limit that counts the threads left out too. */
  const COUNT_OWN_THREADS: bool
  /** true models a summary that moves the reader to the end of what it counted. */
  const SUMMARY_MOVES: bool

  /** true models leaving out every own post, not only the threads with nothing else. */
  const LEAVE_OUT_POSTS: bool

  type Post = { thread: int, mine: bool }

  pure val PAGE_POSTS = 3
  pure val LIMIT = 1
  pure val MAX_POSTS = 7
  pure val THREADS = Set(1, 2, 3)

  /** posts[i] is the post with seq i + 1. */
  var posts: List[Post]
  var since: int
  /** Whether `since` carries exclude_own. */
  var excludeOwn: bool
  /** Ghosts: the seqs the reader received, in order; the seqs of the threads left out. */
  var delivered: List[int]
  var leftOut: Set[int]
  var cutSeen: bool
  var fullSeen: bool
  /** Ghosts: an answer listed a thread with only own posts under exclude_own; a cut answer had no thread. */
  var ownListed: bool
  var emptyCut: bool
  /** Ghosts under exclude_own, each of one answer: a post left out of a thread it listed; an own post it listed. */
  var threadTorn: bool
  var ownBesideOthers: bool

  pure def min(a: int, b: int): int = if (a < b) a else b
  pure def toSet(l: List[int]): Set[int] = l.foldl(Set(), (s, x) => s.union(Set(x)))
  /** The threads of the rows that are news to the reader. */
  pure def newsIn(ps: List[Post], own: bool, seqs: List[int]): Set[int] =
    toSet(seqs).filter(q => not(own and ps[q - 1].mine)).map(q => ps[q - 1].thread)
  pure def listed(ps: List[Post], own: bool, seqs: List[int]): List[int] =
    seqs.select(q => newsIn(ps, own, seqs).contains(ps[q - 1].thread) and not(LEAVE_OUT_POSTS and own and ps[q - 1].mine))
  /** The index of the first row whose prefix spans more than LIMIT threads, or the row count. */
  pure def cutAt(ps: List[Post], own: bool, seqs: List[int]): int =
    seqs.indices().fold(seqs.length(), (end, i) => if (i < end and newsIn(ps, own, seqs.slice(0, i + 1)).size() > LIMIT) i else end)

  /** The server's answer to get_updates(since). */
  pure def answer(ps: List[Post], own: bool, from: int): { rows: List[int], omitted: Set[int], next: int, cut: bool, full: bool } =
    val maxSeq = ps.length()
    val page = range(from + 1, min(maxSeq, from + PAGE_POSTS) + 1)
    val read = if (LEAVE_OUT_FIRST) listed(ps, own, page) else page
    val end = cutAt(ps, own and not(COUNT_OWN_THREADS), read)
    val cut = end < read.length()
    val kept = if (cut and KEEP_EXTRA_ROW) read.slice(0, end + 1) else read.slice(0, end)
    val keptLast = if (end == 0) from else read[end - 1]
    val full = read.length() >= PAGE_POSTS
    val rows = listed(ps, own, kept)
    {
      rows: rows,
      omitted: toSet(kept).exclude(toSet(rows)),
      cut: cut,
      full: full,
      next: if (cut and not(CUT_TO_MAX)) keptLast else if (full and read.length() > 0) read[read.length() - 1] else maxSeq,
    }

  action init = all {
    posts' = List(), since' = 0, excludeOwn' = false, delivered' = List(), leftOut' = Set(),
    cutSeen' = false, fullSeen' = false, ownListed' = false, emptyCut' = false, threadTorn' = false, ownBesideOthers' = false,
  }

  action unchangedReader = all {
    since' = since, excludeOwn' = excludeOwn, delivered' = delivered, leftOut' = leftOut,
    cutSeen' = cutSeen, fullSeen' = fullSeen, ownListed' = ownListed, emptyCut' = emptyCut,
    threadTorn' = threadTorn, ownBesideOthers' = ownBesideOthers,
  }

  action write = all {
    posts.length() < MAX_POSTS,
    nondet t = THREADS.oneOf()
    nondet mine = Bool.oneOf()
    posts' = posts.append({ thread: t, mine: mine }),
    unchangedReader,
  }

  action call = {
    nondet asked = Bool.oneOf()
    val own = excludeOwn or asked
    val a = answer(posts, own, since)
    val threads = toSet(a.rows).map(q => posts[q - 1].thread)
    all {
      since' = a.next,
      excludeOwn' = own,
      delivered' = delivered.concat(a.rows),
      leftOut' = leftOut.union(a.omitted),
      cutSeen' = (cutSeen or a.cut),
      fullSeen' = (fullSeen or a.full),
      ownListed' = (ownListed or (own and threads != newsIn(posts, true, a.rows))),
      emptyCut' = (emptyCut or (a.cut and a.rows.length() == 0)),
      threadTorn' = (threadTorn or a.omitted.exists(q => threads.contains(posts[q - 1].thread))),
      ownBesideOthers' = (ownBesideOthers or (own and toSet(a.rows).exists(q => posts[q - 1].mine))),
      posts' = posts,
    }
  }

  /** It answers counts only; the reader calls again with the since it had. */
  action summarise = all {
    posts' = posts,
    since' = if (SUMMARY_MOVES) answer(posts, excludeOwn, since).next else since,
    excludeOwn' = excludeOwn, delivered' = delivered, leftOut' = leftOut,
    cutSeen' = cutSeen, fullSeen' = fullSeen, ownListed' = ownListed, emptyCut' = emptyCut,
    threadTorn' = threadTorn, ownBesideOthers' = ownBesideOthers,
  }

  action step = any { write, call, summarise }

  /** The reader holds the posts 1..since but those of the threads left out, each once, in seq order. */
  val exactlyOnce = delivered == range(1, since + 1).select(q => not(leftOut.contains(q)))
  /** Nothing somebody else wrote is ever left out. */
  val onlyOwnLeftOut = leftOut.forall(q => posts[q - 1].mine)
  /** Under exclude_own every thread listed has a post by somebody else in that answer. */
  val noOwnThreads = not(ownListed)
  /** A thread is left out whole: no answer lists a thread without one of its posts there. */
  val leftOutWhole = not(threadTorn)
  /** An answer cut by the limit always lists a thread. */
  val cutHasNews = not(emptyCut)

  // --- reachability witnesses (violated by design) ---
  val neverCut = not(cutSeen)
  val neverFullPage = not(fullSeen)
  val neverLeftOut = leftOut == Set()
  /** Under exclude_own an answer still brings own posts, in a thread where somebody else wrote. */
  val neverOwnBesideOthers = not(ownBesideOthers)
}

module correct {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = false, LEAVE_OUT_FIRST = false, COUNT_OWN_THREADS = false, LEAVE_OUT_POSTS = false, SUMMARY_MOVES = false).*
}

module bugCutToMax {
  import updatesPaging(CUT_TO_MAX = true, KEEP_EXTRA_ROW = false, LEAVE_OUT_FIRST = false, COUNT_OWN_THREADS = false, LEAVE_OUT_POSTS = false, SUMMARY_MOVES = false).*
}

module bugKeepExtraRow {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = true, LEAVE_OUT_FIRST = false, COUNT_OWN_THREADS = false, LEAVE_OUT_POSTS = false, SUMMARY_MOVES = false).*
}

module bugLeaveOutFirst {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = false, LEAVE_OUT_FIRST = true, COUNT_OWN_THREADS = false, LEAVE_OUT_POSTS = false, SUMMARY_MOVES = false).*
}

module bugCountOwnThreads {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = false, LEAVE_OUT_FIRST = false, COUNT_OWN_THREADS = true, LEAVE_OUT_POSTS = false, SUMMARY_MOVES = false).*
}

module bugLeaveOutPosts {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = false, LEAVE_OUT_FIRST = false, COUNT_OWN_THREADS = false, LEAVE_OUT_POSTS = true, SUMMARY_MOVES = false).*
}

module bugSummaryMoves {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = false, LEAVE_OUT_FIRST = false, COUNT_OWN_THREADS = false, LEAVE_OUT_POSTS = false, SUMMARY_MOVES = true).*
}
