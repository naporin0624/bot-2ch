// -*- mode: Bluespec; -*-
/**
 * get_updates paging with a thread limit (plan docs/superpowers/plans/2026-12-19-order-limit.md).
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
 * Reader automaton (the client loop; the server is stateless): Waiting(since) --Answered{rows, next}--> Waiting(next).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/updates-paging.qnt
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=exactlyOnce --max-samples 5000 --max-steps 16         # holds
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugCutToMax --invariant=exactlyOnce --max-samples 5000 --max-steps 16     # violated (bug instance)
 *   mise exec -- quint run specs/updates-paging.qnt --main=bugKeepExtraRow --invariant=exactlyOnce --max-samples 5000 --max-steps 16 # violated (bug instance)
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=neverCut --max-samples 5000 --max-steps 16             # violated by design (witness)
 *   mise exec -- quint run specs/updates-paging.qnt --main=correct --invariant=neverFullPage --max-samples 5000 --max-steps 16        # violated by design (witness)
 */
module updatesPaging {
  /** true models a cut answer that still continues at max(seq), skipping the rows it left out. */
  const CUT_TO_MAX: bool
  /** true models a cut that keeps the first row of the extra thread but continues before it. */
  const KEEP_EXTRA_ROW: bool

  pure val PAGE_POSTS = 3
  pure val LIMIT = 1
  pure val MAX_POSTS = 7
  pure val THREADS = Set(1, 2, 3)

  /** posts[i] is the thread of the post with seq i + 1. */
  var posts: List[int]
  var since: int
  /** Ghosts: the seqs the reader received, in order; whether a cut / a full page was answered. */
  var delivered: List[int]
  var cutSeen: bool
  var fullSeen: bool

  pure def min(a: int, b: int): int = if (a < b) a else b
  pure def threadsIn(ps: List[int], seqs: List[int]): int = seqs.foldl(Set(), (s, q) => s.union(Set(ps[q - 1]))).size()
  /** The index of the first row whose prefix spans more than LIMIT threads, or the row count. */
  pure def cutAt(ps: List[int], seqs: List[int]): int =
    seqs.indices().fold(seqs.length(), (end, i) => if (i < end and threadsIn(ps, seqs.slice(0, i + 1)) > LIMIT) i else end)

  /** The server's answer to get_updates(since). */
  pure def answer(ps: List[int], from: int): { rows: List[int], next: int, cut: bool, full: bool } =
    val maxSeq = ps.length()
    val read = range(from + 1, min(maxSeq, from + PAGE_POSTS) + 1)
    val end = cutAt(ps, read)
    val cut = end < read.length()
    val kept = if (cut and KEEP_EXTRA_ROW) read.slice(0, end + 1) else read.slice(0, end)
    val keptLast = if (end == 0) from else read[end - 1]
    val full = read.length() >= PAGE_POSTS
    {
      rows: kept,
      cut: cut,
      full: full,
      next: if (cut and not(CUT_TO_MAX)) keptLast else if (full and read.length() > 0) read[read.length() - 1] else maxSeq,
    }

  action init = all { posts' = List(), since' = 0, delivered' = List(), cutSeen' = false, fullSeen' = false }

  action write = all {
    posts.length() < MAX_POSTS,
    nondet t = THREADS.oneOf()
    posts' = posts.append(t),
    since' = since, delivered' = delivered, cutSeen' = cutSeen, fullSeen' = fullSeen,
  }

  action call = all {
    val a = answer(posts, since)
    all {
      since' = a.next,
      delivered' = delivered.concat(a.rows),
      cutSeen' = (cutSeen or a.cut),
      fullSeen' = (fullSeen or a.full),
    },
    posts' = posts,
  }

  action step = any { write, call }

  /** The reader holds exactly the posts 1..since, each once, in seq order. */
  val exactlyOnce = delivered == range(1, since + 1)

  // --- reachability witnesses (violated by design) ---
  val neverCut = not(cutSeen)
  val neverFullPage = not(fullSeen)
}

module correct {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = false).*
}

module bugCutToMax {
  import updatesPaging(CUT_TO_MAX = true, KEEP_EXTRA_ROW = false).*
}

module bugKeepExtraRow {
  import updatesPaging(CUT_TO_MAX = false, KEEP_EXTRA_ROW = true).*
}
