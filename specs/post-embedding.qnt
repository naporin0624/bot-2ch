// -*- mode: Bluespec; -*-
/**
 * The vectors of one post (docs/superpowers/plans/2026-12-24-semantic-search.md; packages/domain/src/post-embedding.ts,
 * apps/web/src/server/services/embedding/).
 *
 * D1 and the index cannot be written together, and there is no queue. Two workers embed: the write's waitUntil and the
 * hourly cron. Each reads the row, upserts the vectors, then marks the row; it can die between any two steps. Meanwhile
 * the thread can move to another board (the board is in the vectors' metadata) and the post can be deleted.
 *   mark  — a conditional UPDATE: only while the row is the one that was read (`version` stands for embed_after).
 *   grace — a move, a delete and a counted failure set embed_after ahead of now by more than any worker lives. The cron
 *           takes the row only then, and so does the write, so `graceEnds` requires that every worker that read an older row is gone.
 * MAX_FAILURES stands for 5: the instances use 2.
 *
 * Mirrors post-embedding.ts 1:1:
 *   State variants                                  <-> PostEmbedding (pending / embedded / abandoned / removing / removed)
 *   onEmbedded / onFailed / onMoved / onDeleted / onCleared <-> transition() cases; moved and deleted run as D1 triggers
 *   Pending offers an embed, Removing a removal     <-> fx()
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/post-embedding.qnt
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --invariant=safety --max-samples 20000 --max-steps 40                       # holds
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --step=race --invariant=safety --max-samples 200000 --max-steps 15 # holds
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugWriteInGrace --step=race --invariant=embeddedIsCurrent --max-samples 200000 --max-steps 15 # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugNoGrace --step=race --invariant=embeddedIsCurrent --max-samples 50000 --max-steps 15 # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugNoGrace --step=race --invariant=removedIsClean --max-samples 50000 --max-steps 15    # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugMarkUnchecked --invariant=embeddedIsCurrent --max-samples 50000 --max-steps 30    # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugMarkUnchecked --invariant=deletedStaysDeleted --max-samples 50000 --max-steps 30  # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugMoveKeepsState --invariant=embeddedIsCurrent --max-samples 50000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugMoveRevives --invariant=deletedStaysDeleted --max-samples 50000 --max-steps 30    # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugOutageCounts --invariant=abandonedOnlyByFaults --max-samples 50000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=bugBodyOutageCounts --invariant=abandonedOnlyByFaults --max-samples 50000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --invariant=neverEmbeddedAfterMove --max-samples 50000 --max-steps 30        # violated by design (witness)
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --invariant=neverRemoved --max-samples 50000 --max-steps 30                  # violated by design (witness)
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --invariant=neverAbandoned --max-samples 50000 --max-steps 30                # violated by design (witness)
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --invariant=neverStaleMark --max-samples 50000 --max-steps 30                # violated by design (witness)
 *   mise exec -- quint run specs/post-embedding.qnt --main=correct --invariant=neverDiedAfterUpsert --max-samples 50000 --max-steps 30          # violated by design (witness)
 */
module postEmbedding {
  const MAX_FAILURES: int
  /** false: the cron takes a moved or deleted row at once. */
  const GRACE: bool
  /** false: the mark does not check that the row is still the one that was read. */
  const MARK_CHECKED: bool
  /** false: a move leaves an embedded post as it is. */
  const MOVE_RESETS: bool
  /** false: a move also sets the posts already deleted back to pending. */
  const MOVE_SKIPS_DELETED: bool
  /** false: the write takes its post while the grace runs, next to a cron run that read it before the move. */
  const WRITE_WAITS: bool
  /** false: a failure while the model or the index is down counts against the post. */
  const OUTAGE_FREE: bool
  /** false: a body that R2 does not answer for counts against the post, as a missing one does. */
  const BODY_OUTAGE_FREE: bool

  type State = Pending(int) | Embedded | Abandoned | Removing | Removed
  type Vectors = NoVectors | OnBoard(str)
  type Task = Embed | Remove
  /** What a worker read, and whether it wrote to the index yet. */
  type Worker = { task: Task, version: int, attempts: int, board: str, wrote: bool }
  type Slot = Idle | Busy(Worker)

  pure val BOARDS = Set("a", "b")
  pure val WORKERS = Set("write", "cron")
  pure val MAX_VERSION = 5

  // --- the row in D1 ---
  var state: State
  var version: int
  /** embed_after has passed. */
  var due: bool
  var board: str
  var live: bool
  // --- the index ---
  var vectors: Vectors
  // --- workers: the write's waitUntil runs once, cron runs never overlap ---
  var workers: str -> Slot
  var writeRan: bool
  /** Ghost: failures that were the post's own, since the last reset. */
  var faults: int
  /** Ghosts for the witnesses. */
  var staleMark: bool
  var diedAfterUpsert: bool

  // --- transition() ---
  pure def onEmbedded(s: State): State = match s {
    | Pending(_) => Embedded
    | Embedded => s
    | Abandoned => s
    | Removing => s
    | Removed => s
  }
  pure def onFailed(s: State): State = match s {
    | Pending(n) => if (n + 1 >= MAX_FAILURES) Abandoned else Pending(n + 1)
    | Embedded => s
    | Abandoned => s
    | Removing => s
    | Removed => s
  }
  pure def onMoved(s: State): State = match s {
    | Pending(_) => Pending(0)
    | Embedded => if (MOVE_RESETS) Pending(0) else s
    | Abandoned => Pending(0)
    | Removing => if (MOVE_SKIPS_DELETED) s else Pending(0)
    | Removed => if (MOVE_SKIPS_DELETED) s else Pending(0)
  }
  pure def onDeleted(s: State): State = match s {
    | Pending(_) => Removing
    | Embedded => Removing
    | Abandoned => Removing
    | Removing => s
    | Removed => s
  }
  pure def onCleared(s: State): State = match s {
    | Removing => Removed
    | Pending(_) => s
    | Embedded => s
    | Abandoned => s
    | Removed => s
  }

  pure def attemptsOf(s: State): int = match s { | Pending(n) => n | _ => 0 }

  action unchangedRow = all { state' = state, version' = version, due' = due, board' = board, live' = live, faults' = faults }
  action unchangedGhosts = all { staleMark' = staleMark, diedAfterUpsert' = diedAfterUpsert }
  action free(name: str): bool = all { workers' = workers.set(name, Idle), writeRan' = writeRan }

  action init = all {
    state' = Pending(0), version' = 0, due' = true, board' = "a", live' = true,
    vectors' = NoVectors,
    workers' = WORKERS.mapBy(_ => Idle), writeRan' = false,
    faults' = 0, staleMark' = false, diedAfterUpsert' = false,
  }

  def reading(task: Task): Slot = Busy({ task: task, version: version, attempts: attemptsOf(state), board: board, wrote: false })

  /** waitUntil: once, right after the write. In the grace it leaves the row to the cron. */
  action writeReads = all {
    not(writeRan),
    not(WRITE_WAITS) or due,
    match state { | Pending(_) => true | _ => false },
    workers' = workers.set("write", reading(Embed)), writeRan' = true,
    unchangedRow, vectors' = vectors, unchangedGhosts,
  }

  /** The cron lists only rows that are due. */
  action cronReads = all {
    workers.get("cron") == Idle,
    due,
    match state {
      | Pending(_) => workers' = workers.set("cron", reading(Embed))
      | Removing => workers' = workers.set("cron", reading(Remove))
      | _ => all { false, workers' = workers }
    },
    writeRan' = writeRan, unchangedRow, vectors' = vectors, unchangedGhosts,
  }

  /** The upsert (with the board that was read), or the deletion by ids. */
  action writeIndex = {
    nondet name = WORKERS.oneOf()
    match workers.get(name) {
      | Idle => all { false, unchangedRow, vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts }
      | Busy(w) => all {
          not(w.wrote),
          vectors' = match w.task { | Embed => OnBoard(w.board) | Remove => NoVectors },
          workers' = workers.set(name, Busy({ ...w, wrote: true })),
          writeRan' = writeRan, unchangedRow, unchangedGhosts,
        }
    }
  }

  action mark = {
    nondet name = WORKERS.oneOf()
    match workers.get(name) {
      | Idle => all { false, unchangedRow, vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts }
      | Busy(w) => {
          val same = w.version == version and w.attempts == attemptsOf(state)
          val marked = match w.task {
            | Embed => if (MARK_CHECKED) onEmbedded(state) else Embedded
            | Remove => onCleared(state)
          }
          all {
            w.wrote,
            if (same or not(MARK_CHECKED)) all { state' = marked, staleMark' = staleMark } else all { state' = state, staleMark' = true },
            version' = version, due' = due, board' = board, live' = live, faults' = faults,
            vectors' = vectors, free(name), diedAfterUpsert' = diedAfterUpsert,
          }
        }
    }
  }

  /** The cron finds that the post itself cannot be embedded (the probe worked, or its body is missing): counted, and left alone for a while. */
  action postFails = match workers.get("cron") {
    | Idle => all { false, unchangedRow, vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts }
    | Busy(w) => all {
        w.task == Embed, not(w.wrote), version < MAX_VERSION,
        if (w.version == version) all { state' = onFailed(state), version' = version + 1, due' = false, faults' = faults + 1 }
        else all { state' = state, version' = version, due' = due, faults' = faults },
        board' = board, live' = live, vectors' = vectors, free("cron"), unchangedGhosts,
      }
  }

  /** What the cron needs is down: the run stops and the row stays as it was. */
  action backendDown(harmless: bool): bool = match workers.get("cron") {
    | Idle => all { false, unchangedRow, vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts }
    | Busy(w) => all {
        w.task == Embed, not(w.wrote),
        state' = if (harmless or w.version != version) state else onFailed(state),
        version' = version, due' = due, board' = board, live' = live, faults' = faults,
        vectors' = vectors, free("cron"), unchangedGhosts,
      }
  }

  /** The model or the index. */
  action outage = backendDown(OUTAGE_FREE)
  /** R2, which holds the long bodies. */
  action bodyOutage = backendDown(BODY_OUTAGE_FREE)

  /** Any worker can die at any point (the write's worker also when its embedding fails: it counts nothing). */
  action die = {
    nondet name = WORKERS.oneOf()
    match workers.get(name) {
      | Idle => all { false, unchangedRow, vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts }
      | Busy(w) => all { unchangedRow, vectors' = vectors, free(name), staleMark' = staleMark, diedAfterUpsert' = (diedAfterUpsert or w.wrote) }
    }
  }

  action move = all {
    version < MAX_VERSION,
    nondet target = BOARDS.exclude(Set(board)).oneOf()
    board' = target,
    state' = onMoved(state), version' = version + 1, due' = false, live' = live, faults' = 0,
    vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts,
  }

  action delete = all {
    live, version < MAX_VERSION,
    live' = false, state' = onDeleted(state), version' = version + 1, due' = false, board' = board, faults' = faults,
    vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts,
  }

  /** embed_after passes: longer than any worker lives, so those that read an older row are gone. */
  action graceEnds = all {
    not(due),
    not(GRACE) or WORKERS.forall(name => match workers.get(name) { | Idle => true | Busy(w) => w.version == version }),
    due' = true,
    state' = state, version' = version, board' = board, live' = live, faults' = faults,
    vectors' = vectors, workers' = workers, writeRan' = writeRan, unchangedGhosts,
  }

  action step = any { writeReads, cronReads, writeIndex, mark, postFails, outage, bodyOutage, die, move, delete, graceEnds }
  /** Only what the race of the two workers needs, so that random runs reach it. */
  action race = any { writeReads, cronReads, writeIndex, mark, move, delete, graceEnds }

  // --- invariants ---
  /** An embedded post is live and its vectors carry its board: the prefilter finds it. */
  val embeddedIsCurrent = state == Embedded implies vectors == OnBoard(board)
  /** Once removed, nothing of the post is left in the index, and nothing can put it back. */
  val removedIsClean = state == Removed implies vectors == NoVectors
  val deletedStaysDeleted = not(live) implies (state == Removing or state == Removed)
  /** An outage never gives a post up. */
  val abandonedOnlyByFaults = state == Abandoned implies faults >= MAX_FAILURES
  val safety = embeddedIsCurrent and removedIsClean and deletedStaysDeleted and abandonedOnlyByFaults

  // --- witnesses ---
  val neverEmbeddedAfterMove = not(state == Embedded and board == "b")
  val neverRemoved = state != Removed
  val neverAbandoned = state != Abandoned
  val neverStaleMark = not(staleMark)
  val neverDiedAfterUpsert = not(diedAfterUpsert)
}

module correct { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = true, MOVE_RESETS = true, MOVE_SKIPS_DELETED = true, WRITE_WAITS = true, OUTAGE_FREE = true, BODY_OUTAGE_FREE = true).* }
module bugNoGrace { import postEmbedding(MAX_FAILURES = 2, GRACE = false, MARK_CHECKED = true, MOVE_RESETS = true, MOVE_SKIPS_DELETED = true, WRITE_WAITS = true, OUTAGE_FREE = true, BODY_OUTAGE_FREE = true).* }
module bugMarkUnchecked { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = false, MOVE_RESETS = true, MOVE_SKIPS_DELETED = true, WRITE_WAITS = true, OUTAGE_FREE = true, BODY_OUTAGE_FREE = true).* }
module bugMoveKeepsState { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = true, MOVE_RESETS = false, MOVE_SKIPS_DELETED = true, WRITE_WAITS = true, OUTAGE_FREE = true, BODY_OUTAGE_FREE = true).* }
module bugMoveRevives { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = true, MOVE_RESETS = true, MOVE_SKIPS_DELETED = false, WRITE_WAITS = true, OUTAGE_FREE = true, BODY_OUTAGE_FREE = true).* }
module bugOutageCounts { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = true, MOVE_RESETS = true, MOVE_SKIPS_DELETED = true, WRITE_WAITS = true, OUTAGE_FREE = false, BODY_OUTAGE_FREE = true).* }
module bugBodyOutageCounts { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = true, MOVE_RESETS = true, MOVE_SKIPS_DELETED = true, WRITE_WAITS = true, OUTAGE_FREE = true, BODY_OUTAGE_FREE = false).* }
module bugWriteInGrace { import postEmbedding(MAX_FAILURES = 2, GRACE = true, MARK_CHECKED = true, MOVE_RESETS = true, MOVE_SKIPS_DELETED = true, WRITE_WAITS = false, OUTAGE_FREE = true, BODY_OUTAGE_FREE = true).* }
