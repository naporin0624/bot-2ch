// -*- mode: Bluespec; -*-
/**
 * One get_updates token for updates and calls, scoped to a board (#45 since_time, #49; design
 * docs/superpowers/specs/2026-12-21-bot-feature-requests-design.md §4, §5). Built on specs/updates-paging.qnt.
 *
 * Writers append posts to boards; a post may call (mention or reply to) trips. Moderation deletes posts. A reader
 * calls get_updates again and again with the token it got back (`g1_{u, c, b?, t?, x?}`), or starts from no token (the
 * recent posts, or `since_time`) or from an old `u1_X` token. The server is stateless:
 *   - resolveUpdatesStart (§5.3): the start position, or VALIDATION_FAILED when the board / trip arguments disagree
 *     with the token (a board token called without that board, a global g1_ token called with a board, another trip,
 *     another set of excluded boards; leaving exclude_board out counts as another set)
 *   - since_time t: the lowest seq with created_at >= t, looking TIME_MARGIN posts below the first one by created_at,
 *     minus 1 (maxSeq when none). A post takes its time before its body is saved and its seq after, so created_at is
 *     any value here, not ordered by seq. `correct` looks below every post; TIME_MARGIN = 0 loses posts (#259)
 *   - updates: the in-scope posts after u, at most UPDATES_PAGE; u' = the last row on a full page, else maxSeq (the
 *     thread-limit cut is updates-paging.qnt's)
 *   - exclude_own (`o` in the token) and summary: updates-paging.qnt
 *   - exclude_board: the updates skip those boards; calls still come from them (a bot is never deaf to its trip)
 *   - calls: the trip's live in-scope calls in (c, maxSeq], oldest first, CALLS_PAGE + 1 read; c' = the last one
 *     returned when cut, else maxSeq
 * The environment is stricter than D1 (§5.4 reads one batch): the answer's maxSeq and updates rows may come from an
 * older snapshot than the calls rows, so the calls' bound `seq <= maxSeq` is what keeps them exactly once.
 *
 * has_more (u' < maxSeq or c' < maxSeq) is pinned in apps/web/src/server/services/thread/window.test.ts, not modelled here.
 *
 * Reader automaton (the client loop): Idle --Begin(token)--> Waiting(token) --Replied(answer)--> Answered(answer)
 *   --Read--> Waiting(answer.next); Refused keeps Waiting. fx(Waiting(t)) = Fetch(t), fx(Answered(a)) = Deliver(a).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/updates-token.qnt
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=updatesExactlyOnce --max-samples 5000 --max-steps 16       # holds
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=callsExactlyOnce --max-samples 5000 --max-steps 16         # holds
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=scopeKept --max-samples 5000 --max-steps 16                # holds
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=legacyNoGap --max-samples 5000 --max-steps 16              # holds
 *   mise exec -- quint run specs/updates-token.qnt --main=bugCallsToMax --invariant=callsExactlyOnce --max-samples 5000 --max-steps 16   # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugSharedPosition --invariant=callsExactlyOnce --max-samples 5000 --max-steps 16 # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugCallsAboveMax --invariant=callsExactlyOnce --max-samples 5000 --max-steps 16 # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugLooseScope --invariant=scopeKept --max-samples 5000 --max-steps 16           # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugLooseScope --invariant=updatesExactlyOnce --max-samples 5000 --max-steps 16  # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugLooseScope --invariant=callsExactlyOnce --max-samples 5000 --max-steps 16    # violated (bug instance: the trip binding matters)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugLegacyCToMax --invariant=legacyNoGap --max-samples 5000 --max-steps 16       # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverCallsCut --max-samples 5000 --max-steps 16             # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverUpdatesCutAlone --max-samples 5000 --max-steps 16      # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverRefusedBoardOnGlobal --max-samples 5000 --max-steps 16 # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverRefusedOtherBoard --max-samples 5000 --max-steps 16    # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverRefusedOtherTrip --max-samples 5000 --max-steps 16     # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverLegacyCall --max-samples 5000 --max-steps 16           # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=nothingLostAfterTime --max-samples 5000 --max-steps 16      # holds
 *   mise exec -- quint run specs/updates-token.qnt --main=bugStartAtFirstByTime --invariant=nothingLostAfterTime --max-samples 5000 --max-steps 16 # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverOlderPost --max-samples 5000 --max-steps 16            # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverStaleSnapshot --max-samples 5000 --max-steps 16        # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugLooseExclusion --invariant=updatesExactlyOnce --max-samples 5000 --max-steps 16 # violated (bug instance: posts skipped silently)
 *   mise exec -- quint run specs/updates-token.qnt --main=bugDeafToExcluded --invariant=callsExactlyOnce --max-samples 5000 --max-steps 16 # violated (bug instance)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverCallFromExcluded --max-samples 5000 --max-steps 16     # violated by design (witness)
 *   mise exec -- quint run specs/updates-token.qnt --main=correct --invariant=neverRefusedOtherExclusion --max-samples 5000 --max-steps 16 # violated by design (witness)
 */
module updatesToken {
  /** true models c' = maxSeq even when the calls were cut. */
  const CALLS_TO_MAX: bool
  /** true models one position for both streams (the token carries u' as c). */
  const SHARED_POSITION: bool
  /** true models reading calls without `seq <= maxSeq`. */
  const CALLS_ABOVE_MAX: bool
  /** true models resolveUpdatesStart taking the board and trip arguments over the token's. */
  const LOOSE_SCOPE: bool
  /** true models a legacy u1_X token resolving to c = maxSeq instead of c = X. */
  const LEGACY_C_TO_MAX: bool
  /** true models taking the exclude_board argument over the token's. */
  const LOOSE_EXCLUSION: bool
  /** true models exclude_board filtering the calls as well. */
  const DEAF_TO_EXCLUDED: bool
  /** How many posts below the first one by time the start of since_time looks. */
  const TIME_MARGIN: int

  /** `board` and `exclude_board` cannot be given together, so a scope is one of three. */
  type Scope = AllBoards | OnBoard(str) | Except(Set[str])
  type TripArg = NoTrip | ForTrip(str)
  type TimeArg = NoTime | At(int)
  type Position = { u: int, c: int, b: Scope, t: TripArg }
  /** Fresh: no since (with or without since_time); Legacy: u1_X; G1: the new token. */
  type Token = Fresh(TimeArg) | Legacy(int) | G1(Position)
  type Reason = BoardOnGlobal | OtherBoard | OtherExclusion | OtherTrip
  type Resolved = Rejected(Reason) | Start(Position)
  type Answer = { threads: List[int], calls: List[int], next: Token }
  type Reader = Idle | Waiting(Token) | Answered(Answer)
  type Event = Begin(Token) | Replied(Answer) | Refused(Reason) | Read
  type Effect = Fetch(Token) | Deliver(Answer)
  type Post = { board: str, calls: Set[str], at: int, live: bool }

  pure val UPDATES_PAGE = 2
  pure val CALLS_PAGE = 1
  pure val RECENT_POSTS = 2
  pure val MAX_POSTS = 6
  pure val BOARDS = Set("a", "b")
  pure val TRIPS = Set("T", "S")
  pure val TIMES = 1.to(3)
  pure val SCOPES = Set(AllBoards, OnBoard("a"), OnBoard("b"), Except(Set("a")), Except(Set("b")))
  pure val TRIP_ARGS = Set(NoTrip, ForTrip("T"), ForTrip("S"))

  /** posts[i] is the post with seq i + 1. */
  var posts: List[Post]
  var reader: Reader
  /** Ghosts: where the reader started, its scope, the trip and the c it bound at, what it received. */
  var startU: int
  var scope: Scope
  var boundTrip: TripArg
  var callsFrom: int
  var legacyBound: bool
  var threadsSeen: List[int]
  var callsSeen: List[int]
  var leaked: bool
  /** Ghosts for the witnesses. */
  var callsCut: bool
  var updatesCutAlone: bool
  var refusals: Set[Reason]
  /** since_time started after a post at or after that time. */
  var lostAfterTime: bool
  /** since_time brought a post from before that time. */
  var olderPost: bool
  var stale: bool

  // --- the reader automaton: transition() / fx() ---
  pure def transition(r: Reader, e: Event): Reader = match r {
    | Idle => match e { | Begin(t) => Waiting(t) | Replied(_) => r | Refused(_) => r | Read => r }
    | Waiting(_) => match e { | Begin(_) => r | Replied(a) => Answered(a) | Refused(_) => r | Read => r }
    | Answered(a) => match e { | Begin(_) => r | Replied(_) => r | Refused(_) => r | Read => Waiting(a.next) }
  }
  pure def fx(r: Reader): Set[Effect] = match r {
    | Idle => Set()
    | Waiting(t) => Set(Fetch(t))
    | Answered(a) => Set(Deliver(a))
  }

  // --- the server ---
  /** The seqs in (from, to], ascending. */
  pure def seqs(lo: int, hi: int): List[int] = if (lo < hi) range(lo + 1, hi + 1) else List()
  pure def take(l: List[int], n: int): List[int] = if (l.length() > n) l.slice(0, n) else l
  pure def toSet(l: List[int]): Set[int] = l.foldl(Set(), (s, x) => s.union(Set(x)))
  pure def ascending(l: List[int]): bool = l.foldl({ ok: true, prev: 0 }, (acc, x) => { ok: acc.ok and x > acc.prev, prev: x }).ok
  pure def inScope(ps: List[Post], b: Scope, s: int): bool =
    match b { | AllBoards => true | OnBoard(x) => ps[s - 1].board == x | Except(xs) => not(xs.contains(ps[s - 1].board)) }
  /** Where calls may come from: only `board` narrows them. */
  pure def callsInScope(ps: List[Post], b: Scope, s: int): bool =
    match b { | AllBoards => true | OnBoard(x) => ps[s - 1].board == x | Except(_) => true }
  pure def callsTrip(ps: List[Post], t: TripArg, b: Scope, s: int): bool =
    match t { | NoTrip => false | ForTrip(x) => ps[s - 1].calls.contains(x) and callsInScope(ps, b, s) }
  pure def max(a: int, b: int): int = if (a > b) a else b

  /** since_time: the lowest seq with created_at >= t from TIME_MARGIN below the first by created_at (ties: the lower seq), minus 1; maxSeq if none. */
  pure def timeStart(ps: List[Post], t: int): int =
    val first = seqs(0, ps.length()).foldl(0, (best, s) =>
      if (ps[s - 1].at < t) best else if (best == 0) s else if (ps[s - 1].at < ps[best - 1].at) s else best
    )
    if (first == 0) ps.length()
    else seqs(max(0, first - 1 - TIME_MARGIN), first).select(s => ps[s - 1].at >= t).head() - 1

  pure def isOnBoard(b: Scope): bool = match b { | AllBoards => false | OnBoard(_) => true | Except(_) => false }
  /** Which argument disagrees with the token's scope. */
  pure def mismatch(bound: Scope, arg: Scope): Reason =
    if (isOnBoard(bound)) OtherBoard else if (isOnBoard(arg)) BoardOnGlobal else OtherExclusion

  /** resolveUpdatesStart (§5.3). */
  pure def resolve(ps: List[Post], tok: Token, board: Scope, trip: TripArg): Resolved = match tok {
    | Fresh(time) =>
      val at = match time { | NoTime => max(0, ps.length() - RECENT_POSTS) | At(t) => timeStart(ps, t) }
      Start({ u: at, c: at, b: board, t: trip })
    | Legacy(x) => Start({ u: x, c: if (LEGACY_C_TO_MAX) ps.length() else x, b: board, t: trip })
    | G1(p) =>
      if (LOOSE_SCOPE) Start({ ...p, b: board, t: if (trip == NoTrip) p.t else trip })
      else if (board != p.b and not(LOOSE_EXCLUSION and not(isOnBoard(p.b)) and not(isOnBoard(board)))) Rejected(mismatch(p.b, board))
      else match p.t {
        | NoTrip => Start({ ...p, b: board, t: trip })
        | ForTrip(_) => if (trip == NoTrip or trip == p.t) Start({ ...p, b: board }) else Rejected(OtherTrip)
      }
  }

  /** The answer to get_updates from p; `snapshot` is the maxSeq the batch saw, `ps` the posts the calls read. */
  pure def answer(ps: List[Post], snapshot: int, p: Position): Answer =
    val rows = seqs(p.u, snapshot).select(s => inScope(ps, p.b, s))
    val threads = take(rows, UPDATES_PAGE)
    val uNext = if (rows.length() >= UPDATES_PAGE) threads[UPDATES_PAGE - 1] else snapshot
    val window = seqs(p.c, if (CALLS_ABOVE_MAX) ps.length() else snapshot).select(s =>
      ps[s - 1].live and callsTrip(ps, p.t, p.b, s) and (not(DEAF_TO_EXCLUDED) or inScope(ps, p.b, s)))
    val calls = take(window, CALLS_PAGE)
    val cNext = if (window.length() > CALLS_PAGE and not(CALLS_TO_MAX)) calls[CALLS_PAGE - 1] else snapshot
    { threads: threads, calls: calls, next: G1({ u: uNext, c: if (SHARED_POSITION) uNext else cNext, b: p.b, t: p.t }) }

  pure def tokenScope(tok: Token): Scope = match tok { | G1(p) => p.b | Fresh(_) => AllBoards | Legacy(_) => AllBoards }
  pure def isFirst(tok: Token): bool = match tok { | G1(_) => false | Fresh(_) => true | Legacy(_) => true }
  pure def isLegacy(tok: Token): bool = match tok { | Legacy(_) => true | Fresh(_) => false | G1(_) => false }
  pure def positionOf(tok: Token): Position = match tok {
    | G1(p) => p
    | Fresh(_) => { u: 0, c: 0, b: AllBoards, t: NoTrip }
    | Legacy(_) => { u: 0, c: 0, b: AllBoards, t: NoTrip }
  }
  pure def nextPosition(a: Answer): Position = positionOf(a.next)
  pure def isFetch(e: Effect): bool = match e { | Fetch(_) => true | Deliver(_) => false }
  pure def isDeliver(e: Effect): bool = not(isFetch(e))
  pure val NO_ANSWER: Answer = { threads: List(), calls: List(), next: Fresh(NoTime) }
  pure def fetchedToken(es: Set[Effect]): Token = es.fold(Fresh(NoTime), (t, e) => match e { | Fetch(x) => x | Deliver(_) => t })
  pure def deliveredAnswer(es: Set[Effect]): Answer = es.fold(NO_ANSWER, (a, e) => match e { | Deliver(x) => x | Fetch(_) => a })
  pure def outside(ps: List[Post], b: Scope, a: Answer): bool =
    a.threads.select(s => not(inScope(ps, b, s))).length() > 0 or a.calls.select(s => not(callsInScope(ps, b, s))).length() > 0

  action init = all {
    posts' = List(),
    reader' = Idle,
    startU' = 0,
    scope' = AllBoards,
    boundTrip' = NoTrip,
    callsFrom' = 0,
    legacyBound' = false,
    threadsSeen' = List(),
    callsSeen' = List(),
    leaked' = false,
    callsCut' = false,
    updatesCutAlone' = false,
    refusals' = Set(),
    lostAfterTime' = false,
    olderPost' = false,
    stale' = false,
  }

  action unchangedGhosts = all {
    startU' = startU, scope' = scope, boundTrip' = boundTrip, callsFrom' = callsFrom, legacyBound' = legacyBound,
    threadsSeen' = threadsSeen, callsSeen' = callsSeen, leaked' = leaked,
    callsCut' = callsCut, updatesCutAlone' = updatesCutAlone, refusals' = refusals, lostAfterTime' = lostAfterTime, olderPost' = olderPost, stale' = stale,
  }

  action write = all {
    posts.length() < MAX_POSTS,
    nondet board = BOARDS.oneOf()
    nondet calls = TRIPS.powerset().oneOf()
    nondet at = TIMES.oneOf()
    posts' = posts.append({ board: board, calls: calls, at: at, live: true }),
    reader' = reader,
    unchangedGhosts,
  }

  action deletePost = all {
    posts.length() > 0,
    nondet s = 1.to(posts.length()).oneOf()
    posts' = posts.replaceAt(s - 1, { ...posts[s - 1], live: false }),
    reader' = reader,
    unchangedGhosts,
  }

  /** The bot starts: no since, since_time, or the u1_X it kept from the old server. */
  action begin = all {
    reader == Idle,
    nondet time = TIMES.oneOf()
    nondet x = 0.to(posts.length()).oneOf()
    nondet tok = Set(Fresh(NoTime), Fresh(At(time)), Legacy(x)).oneOf()
    all { reader' = transition(reader, Begin(tok)), posts' = posts, unchangedGhosts },
  }

  /** The driver runs fx: get_updates(token, board, trip). A careful bot passes the token's board; others probe. */
  action fetch = all {
    fx(reader).exists(isFetch),
    val tok = fetchedToken(fx(reader))
    all {
      nondet probe = Bool.oneOf()
      nondet board = SCOPES.oneOf()
      nondet trip = TRIP_ARGS.oneOf()
      val arg = if (probe or isFirst(tok)) board else tokenScope(tok)
      match resolve(posts, tok, arg, trip) {
        | Rejected(why) => all {
          reader' = transition(reader, Refused(why)),
          posts' = posts,
          refusals' = refusals.union(Set(why)),
          startU' = startU, scope' = scope, boundTrip' = boundTrip, callsFrom' = callsFrom, legacyBound' = legacyBound,
          threadsSeen' = threadsSeen, callsSeen' = callsSeen, leaked' = leaked,
          callsCut' = callsCut, updatesCutAlone' = updatesCutAlone, lostAfterTime' = lostAfterTime, olderPost' = olderPost, stale' = stale,
        }
        | Start(p) => all {
          // The batch's snapshot is never older than the token: the reader saw seqs up to max(u, c).
          nondet snapshot = max(p.u, p.c).to(posts.length()).oneOf()
          val a = answer(posts, snapshot, p)
          val q = nextPosition(a)
          val first = isFirst(tok)
          all {
            reader' = transition(reader, Replied(a)),
            posts' = posts,
            startU' = if (first) p.u else startU,
            scope' = if (first) p.b else scope,
            boundTrip' = if (boundTrip == NoTrip) p.t else boundTrip,
            callsFrom' = if (boundTrip == NoTrip and p.t != NoTrip) p.c else callsFrom,
            legacyBound' = (legacyBound or (isLegacy(tok) and p.t != NoTrip)),
            threadsSeen' = threadsSeen,
            callsSeen' = callsSeen,
            leaked' = (leaked or (not(first) and outside(posts, tokenScope(tok), a))),
            callsCut' = (callsCut or (p.t != NoTrip and q.c < snapshot)),
            updatesCutAlone' = (updatesCutAlone or (q.u < snapshot and q.c == snapshot and a.calls.length() > 0)),
            refusals' = refusals,
            lostAfterTime' = (lostAfterTime or (match tok {
              | Fresh(time) => match time { | NoTime => false | At(t) => seqs(0, p.u).select(s => posts[s - 1].at >= t).length() > 0 }
              | Legacy(_) => false
              | G1(_) => false
            })),
            olderPost' = (olderPost or (match tok {
              | Fresh(time) => match time { | NoTime => false | At(t) => a.threads.select(s => posts[s - 1].at < t).length() > 0 }
              | Legacy(_) => false
              | G1(_) => false
            })),
            stale' = (stale or snapshot < posts.length()),
          }
        }
      }
    },
  }

  /** The bot reads the answer and keeps next_since. */
  action deliver = all {
    fx(reader).exists(isDeliver),
    val a = deliveredAnswer(fx(reader))
    all {
      reader' = transition(reader, Read),
      threadsSeen' = threadsSeen.concat(a.threads),
      callsSeen' = callsSeen.concat(a.calls),
      posts' = posts,
      startU' = startU, scope' = scope, boundTrip' = boundTrip, callsFrom' = callsFrom, legacyBound' = legacyBound,
      leaked' = leaked, callsCut' = callsCut, updatesCutAlone' = updatesCutAlone, refusals' = refusals,
      lostAfterTime' = lostAfterTime, olderPost' = olderPost, stale' = stale,
    },
  }

  action step = any { write, deletePost, begin, fetch, deliver }

  // --- invariants (checked whenever the reader holds a g1_ token it has read) ---
  def held(f: (Position) => bool): bool = match reader {
    | Waiting(tok) => match tok { | G1(p) => f(p) | Fresh(_) => true | Legacy(_) => true }
    | Idle => true
    | Answered(_) => true
  }
  def liveCalls(t: TripArg, lo: int, hi: int): Set[int] =
    toSet(seqs(lo, hi).select(s => posts[s - 1].live and callsTrip(posts, t, scope, s)))
  def sentCalls(t: TripArg, lo: int, hi: int): Set[int] = toSet(seqs(lo, hi).select(s => callsTrip(posts, t, scope, s)))

  /** The reader holds exactly the in-scope posts in (start, u], each once, in seq order. */
  val updatesExactlyOnce = held(p => threadsSeen == seqs(startU, p.u).select(s => inScope(posts, scope, s)))
  /** Each live call to the trip in (bound, c] reached the reader once, oldest first; nothing else did. */
  val callsExactlyOnce = held(p =>
    if (boundTrip == NoTrip) callsSeen == List()
    else ascending(callsSeen) and toSet(callsSeen).subseteq(sentCalls(boundTrip, callsFrom, p.c))
      and liveCalls(boundTrip, callsFrom, p.c).subseteq(toSet(callsSeen))
  )
  /** An answer to a scoped token has no thread row outside it, and no call from another board than its `board`. */
  val scopeKept = not(leaked)
  /** Starting from u1_X with a trip, no live call above X is lost. */
  val legacyNoGap = held(p => not(legacyBound) or liveCalls(boundTrip, startU, p.c).subseteq(toSet(callsSeen)))

  /** since_time starts after no post written at or after that time. */
  val nothingLostAfterTime = not(lostAfterTime)

  // --- reachability witnesses (violated by design) ---
  val neverCallsCut = not(callsCut)
  /** Review focus 2: the updates were cut, the calls were not. */
  val neverUpdatesCutAlone = not(updatesCutAlone)
  /** Review focus 1, both ways. */
  val neverRefusedBoardOnGlobal = not(refusals.contains(BoardOnGlobal))
  val neverRefusedOtherBoard = not(refusals.contains(OtherBoard))
  val neverRefusedOtherExclusion = not(refusals.contains(OtherExclusion))
  /** A call reached the reader from a board it excludes. */
  val neverCallFromExcluded = callsSeen.select(s => not(inScope(posts, scope, s))).length() == 0
  val neverRefusedOtherTrip = not(refusals.contains(OtherTrip))
  val neverLegacyCall = not(legacyBound and callsSeen.length() > 0)
  /** since_time brought a post from before that time, which got its seq after a later one: harmless. */
  val neverOlderPost = not(olderPost)
  val neverStaleSnapshot = not(stale)
}

module correct {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugCallsToMax {
  import updatesToken(CALLS_TO_MAX = true, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugSharedPosition {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = true, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugCallsAboveMax {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = true, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugLooseScope {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = true, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugLegacyCToMax {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = true, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugLooseExclusion {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = true, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 6).*
}

module bugDeafToExcluded {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = true, TIME_MARGIN = 6).*
}

module bugStartAtFirstByTime {
  import updatesToken(CALLS_TO_MAX = false, SHARED_POSITION = false, CALLS_ABOVE_MAX = false, LOOSE_SCOPE = false, LEGACY_C_TO_MAX = false, LOOSE_EXCLUSION = false, DEAF_TO_EXCLUDED = false, TIME_MARGIN = 0).*
}
