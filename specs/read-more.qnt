// -*- mode: Bluespec; -*-
/**
 * "続きを読む" for a long post body (design spec §7: per-post render cap; read_post chunks).
 *
 * The thread view reads posts with max_chars = MAX_RENDER_CHARS, so a long body arrives as a `truncated` excerpt.
 * Expanding it pulls GET /api/threads/:id/posts/:no/chunk?offset&length from offset 0, one chunk per press, and
 * renders the concatenation. A response can fail, arrive twice (a retried request), or arrive late after a
 * failure was already reported and a new request issued. The body is N characters; chunks are L long.
 *
 * Mirrors apps/web/src/features/markdown/read-more.ts 1:1 (the remote branch; a `full` body over the cap is
 * revealed locally and needs no fetch):
 *   ReadMore variants  <-> ReadMoreState (collapsed / loading{offset, request} / partial{nextOffset} / failed{offset} / complete)
 *   transition()       <-> transition(); fx() <-> fx() (loading + requested -> fetchChunk{offset})
 *   driverRun          <-> the driver: run fx, dispatch `issued`
 * Text is modelled by its length plus a ghost flag that records a chunk appended at the wrong offset.
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/read-more.qnt
 *   mise exec -- quint run specs/read-more.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                  # holds
 *   mise exec -- quint run specs/read-more.qnt --main=bugAnyOffset --invariant=textIsPrefix --max-samples 10000 --max-steps 30       # violated (bug instance)
 *   mise exec -- quint run specs/read-more.qnt --main=bugNoIssuedMark --invariant=oneFetchPerLoad --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/read-more.qnt --main=correct --invariant=neverComplete --max-samples 10000 --max-steps 30            # violated by design (witness)
 *   mise exec -- quint run specs/read-more.qnt --main=correct --invariant=neverFailed --max-samples 10000 --max-steps 30              # violated by design (witness)
 */
module readMore {
  /** false models a view that appends any chunk that arrives, whatever its offset. */
  const CHECK_OFFSET: bool
  /** false models fx emitting the fetch for as long as the state is loading (no requested / started mark). */
  const ISSUED_MARK: bool

  type Request = Requested | Started
  type ReadMore = Collapsed | Loading({ len: int, offset: int, request: Request }) | Partial({ len: int, nextOffset: int }) | Failed({ len: int, offset: int }) | Complete(int)
  type Event = Expand | ChunkLoaded({ offset: int, chars: int }) | ChunkFailed(int) | Issued

  pure val N = 5
  pure val L = 2

  var rm: ReadMore
  /** Requests in flight, by offset; a delivered response may stay (duplicate delivery). */
  var inflight: Set[int]
  /** Ghost: a chunk was appended at an offset other than the current text length. */
  var misplaced: bool
  /** Ghost: fetches issued since the current loading phase began. */
  var fetches: int
  var everFailed: bool

  pure def chunkAt(offset: int): int = if (offset + L > N) N - offset else L
  pure def nextOf(offset: int): int = offset + chunkAt(offset)

  // --- transition() ---
  pure def onLoading(s: { len: int, offset: int, request: Request }, e: Event): ReadMore = match e {
    | Expand => Loading(s)
    | ChunkLoaded(c) =>
      if (CHECK_OFFSET and c.offset != s.offset) Loading(s)
      else if (c.offset + c.chars >= N) Complete(s.len + c.chars)
      else Partial({ len: s.len + c.chars, nextOffset: c.offset + c.chars })
    | ChunkFailed(offset) => if (offset == s.offset) Failed({ len: s.len, offset: s.offset }) else Loading(s)
    | Issued => Loading({ ...s, request: Started })
  }

  pure def transition(state: ReadMore, e: Event): ReadMore = match state {
    | Collapsed => if (e == Expand) Loading({ len: 0, offset: 0, request: Requested }) else state
    | Loading(s) => onLoading(s, e)
    | Partial(p) => if (e == Expand) Loading({ len: p.len, offset: p.nextOffset, request: Requested }) else state
    | Failed(f) => if (e == Expand) Loading({ len: f.len, offset: f.offset, request: Requested }) else state
    | Complete(_) => state
  }

  // --- fx() ---
  pure def fetchOffset(state: ReadMore): Set[int] = match state {
    | Loading(s) => if (s.request == Requested or not(ISSUED_MARK)) Set(s.offset) else Set()
    | Collapsed => Set()
    | Partial(_) => Set()
    | Failed(_) => Set()
    | Complete(_) => Set()
  }

  pure def textLen(state: ReadMore): int = match state {
    | Collapsed => 0
    | Loading(s) => s.len
    | Partial(p) => p.len
    | Failed(f) => f.len
    | Complete(len) => len
  }

  action init = all { rm' = Collapsed, inflight' = Set(), misplaced' = false, fetches' = 0, everFailed' = false }

  action press = all {
    val after = transition(rm, Expand)
    all {
      rm' = after,
      fetches' = if (after != rm) 0 else fetches,
      inflight' = inflight, misplaced' = misplaced, everFailed' = everFailed,
    },
  }

  /** The driver runs fx (a fetch per offset) and acknowledges with `issued`. */
  action driverRun = all {
    fetchOffset(rm) != Set(),
    rm' = transition(rm, Issued),
    inflight' = inflight.union(fetchOffset(rm)),
    fetches' = fetches + 1,
    misplaced' = misplaced, everFailed' = everFailed,
  }

  action respond = all {
    inflight != Set(),
    nondet offset = inflight.oneOf()
    nondet keep = Set(true, false).oneOf()
    all {
      rm' = transition(rm, ChunkLoaded({ offset: offset, chars: chunkAt(offset) })),
      misplaced' = (misplaced or (transition(rm, ChunkLoaded({ offset: offset, chars: chunkAt(offset) })) != rm and offset != textLen(rm))),
      inflight' = if (keep) inflight else inflight.exclude(Set(offset)),
      fetches' = fetches, everFailed' = everFailed,
    },
  }

  action respondFailed = all {
    inflight != Set(),
    nondet offset = inflight.oneOf()
    all {
      rm' = transition(rm, ChunkFailed(offset)),
      inflight' = inflight.exclude(Set(offset)),
      everFailed' = true,
      misplaced' = misplaced, fetches' = fetches,
    },
  }

  action step = any { press, driverRun, respond, respondFailed }

  // --- invariants ---
  /** What is shown is always a prefix of the body: every chunk was appended at the current length. */
  val textIsPrefix = not(misplaced) and textLen(rm) <= N
  /** One press, one fetch. */
  val oneFetchPerLoad = fetches <= 1
  /** Complete means the whole body. */
  val completeIsWhole = match rm { | Complete(len) => len == N | _ => true }
  val safety = textIsPrefix and oneFetchPerLoad and completeIsWhole

  // --- reachability witnesses (violated by design) ---
  val neverComplete = match rm { | Complete(_) => false | _ => true }
  val neverFailed = not(everFailed)
}

module correct {
  import readMore(CHECK_OFFSET = true, ISSUED_MARK = true).*
}

module bugAnyOffset {
  import readMore(CHECK_OFFSET = false, ISSUED_MARK = true).*
}

module bugNoIssuedMark {
  import readMore(CHECK_OFFSET = true, ISSUED_MARK = false).*
}
