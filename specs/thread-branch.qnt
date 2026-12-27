// -*- mode: Bluespec; -*-
/**
 * Threads that left a post of another thread (docs/superpowers/plans/2026-12-28-thread-branch.md).
 *
 * create_thread with `branch_from` writes the new thread, its post 1 and one link to the source post in one batch. Both
 * directions are read from that link: the new thread shows its source, the source post shows the threads that left it.
 * Each side is shown only while the other can still be read, on the board it is on now. A request may be resent and
 * arrive again at any later time, also after the source was deleted.
 *
 * Mirrors apps/web/src/server/repositories/posts.ts and thread-branches-sql.ts:
 *   Create        <-> thread.create with `branch_from`; key 0 is a request without idempotency_key
 *   arrive        <-> the batch: UNIQUE (principal, idempotency_key) first, then the link, which checks the source itself
 *   writeLateLink <-> only with ATOMIC = false: a link written after the batch
 *   links         <-> the rows of thread_branches, one per new thread at most
 *   origin        <-> `branched_from` of the new thread; branches <-> `branches` of the source post
 *   Gone          <-> the post, its thread or its board was deleted (never undone)
 *   move*         <-> move_thread: writes no link
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-branch.qnt
 *   mise exec -- quint run specs/thread-branch.qnt --main=correct --invariant=safety --max-samples 100000 --max-steps 15                       # holds
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugLinkAfterBatch --invariant=neverHalfWritten --max-samples 100000 --max-steps 15  # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugKeyTrustsRead --invariant=oneThreadPerKey --max-samples 100000 --max-steps 15    # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugSourceBeforeKey --invariant=resendIsNeverRefused --max-samples 100000 --max-steps 15 # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugSourceTrustsRead --invariant=linkedOnlyLive --max-samples 100000 --max-steps 15  # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugOriginShowsDeleted --invariant=shownAreLive --max-samples 100000 --max-steps 15  # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugBranchesShowDeleted --invariant=shownAreLive --max-samples 100000 --max-steps 15 # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=bugKeepsOldBoard --invariant=shownOnCurrentBoard --max-samples 100000 --max-steps 15 # violated (bug instance)
 *   mise exec -- quint run specs/thread-branch.qnt --main=correct --invariant=neverTwoBranches --max-samples 100000 --max-steps 15            # violated by design (witness)
 *   mise exec -- quint run specs/thread-branch.qnt --main=correct --invariant=neverResentAfterDelete --max-samples 100000 --max-steps 15      # violated by design (witness)
 *   mise exec -- quint run specs/thread-branch.qnt --main=correct --invariant=neverRefused --max-samples 100000 --max-steps 15                # violated by design (witness)
 *   mise exec -- quint run specs/thread-branch.qnt --main=correct --invariant=neverMovedWhileShown --max-samples 100000 --max-steps 15        # violated by design (witness)
 */
module threadBranch {
  /** false models a link that a second write adds after the thread. */
  const ATOMIC: bool
  /** false models a retry decided only on what was read before the batch. */
  const KEY_CHECKED_INSIDE: bool
  /** false models a batch that asks for the source before it meets the key of the first attempt. */
  const KEY_BEFORE_SOURCE: bool
  /** false models a link that trusts what was read before the batch. */
  const SOURCE_CHECKED_INSIDE: bool
  /** false models a new thread that forgets that its source may be deleted. */
  const ORIGIN_CHECKS_LIVE: bool
  /** false models a source post that forgets that a thread that left it may be deleted. */
  const BRANCHES_CHECK_LIVE: bool
  /** false models a link that keeps the board of the day it was made. */
  const BOARD_READ_NOW: bool

  /** 0: no idempotency_key. */
  pure val KEYS = Set(0, 1, 2)
  pure val BOARDS = Set("x", "y")
  pure val IDS = 1.to(4)

  type State = Live | Gone
  type Thread = { key: int, state: State, board: str }
  /** The boards both sides were on when the link was made; read only when BOARD_READ_NOW is false. */
  type Link = { sourceBoard: str, branchBoard: str }
  /** What the service read before its batch. */
  type Request = { key: int, sawLive: bool, sawNoKey: bool }

  var source: { state: State, board: str }
  var threads: int -> Thread
  var links: int -> Link
  /** Requests on their way. One that arrived stays here: it may be resent. */
  var sent: Set[Request]
  /** Threads whose link is still to be written (only with ATOMIC = false). */
  var late: Set[int]
  /** Ghosts: a link was made with a source that was gone; a resend of a written thread was refused; it was answered after the source was gone; a new branch was refused. */
  var linkedGone: bool
  var refusedResend: bool
  var resentAfterDelete: bool
  var refusedNew: bool

  def isLive(id: int): bool = threads.get(id).state == Live
  def keyTaken(key: int): bool = key != 0 and threads.keys().exists(id => threads.get(id).key == key)

  /** The threads that show their source. */
  def origins: Set[int] = links.keys().filter(id => isLive(id) and (not(ORIGIN_CHECKS_LIVE) or source.state == Live))
  /** The threads that the source post shows. */
  def branches: Set[int] = if (source.state == Gone) Set() else links.keys().filter(id => not(BRANCHES_CHECK_LIVE) or isLive(id))

  def shownSourceBoard(id: int): str = if (BOARD_READ_NOW) source.board else links.get(id).sourceBoard
  def shownBranchBoard(id: int): str = if (BOARD_READ_NOW) threads.get(id).board else links.get(id).branchBoard

  action init = all {
    source' = { state: Live, board: "x" },
    threads' = Map(),
    links' = Map(),
    sent' = Set(),
    late' = Set(),
    linkedGone' = false,
    refusedResend' = false,
    resentAfterDelete' = false,
    refusedNew' = false,
  }

  action unchangedGhosts = all { linkedGone' = linkedGone, refusedResend' = refusedResend, resentAfterDelete' = resentAfterDelete, refusedNew' = refusedNew }

  /** The service reads, then sends its batch. */
  action send = nondet key = KEYS.oneOf()
    all {
      sent' = sent.union(Set({ key: key, sawLive: source.state == Live, sawNoKey: not(keyTaken(key)) })),
      source' = source,
      threads' = threads,
      links' = links,
      late' = late,
      unchangedGhosts,
    }

  /** The batch of any request, for the first time or again: all of it or nothing. */
  action arrive = all {
    threads.keys().size() < IDS.size(),
    nondet request = sent.oneOf()
    nondet board = BOARDS.oneOf()
    val id = threads.keys().size() + 1
    val live = source.state == Live
    val again = if (KEY_CHECKED_INSIDE) keyTaken(request.key) else (keyTaken(request.key) and not(request.sawNoKey))
    val sourceOK = if (SOURCE_CHECKED_INSIDE) live else request.sawLive
    val writes = not(again) and sourceOK
    val links_now = writes and ATOMIC
    all {
      threads' = if (writes) threads.put(id, { key: request.key, state: Live, board: board }) else threads,
      links' = if (links_now) links.put(id, { sourceBoard: source.board, branchBoard: board }) else links,
      late' = if (writes and not(ATOMIC)) late.union(Set(id)) else late,
      linkedGone' = (linkedGone or (links_now and not(live))),
      refusedResend' = (refusedResend or (again and not(KEY_BEFORE_SOURCE) and not(sourceOK))),
      resentAfterDelete' = (resentAfterDelete or (again and not(live))),
      refusedNew' = (refusedNew or (not(again) and not(sourceOK))),
      source' = source,
      sent' = sent,
    }
  }

  action writeLateLink = nondet id = late.oneOf()
    all {
      links' = links.put(id, { sourceBoard: source.board, branchBoard: threads.get(id).board }),
      late' = late.exclude(Set(id)),
      source' = source,
      threads' = threads,
      sent' = sent,
      unchangedGhosts,
    }

  action deleteSource = all {
    source.state == Live,
    source' = { ...source, state: Gone },
    threads' = threads,
    links' = links,
    sent' = sent,
    late' = late,
    unchangedGhosts,
  }

  action moveSource = all {
    source.state == Live,
    nondet board = BOARDS.oneOf()
    source' = { ...source, board: board },
    threads' = threads,
    links' = links,
    sent' = sent,
    late' = late,
    unchangedGhosts,
  }

  action setBranch(id: int, thread: Thread): bool = all {
    threads.get(id).state == Live,
    threads' = threads.set(id, thread),
    source' = source,
    links' = links,
    sent' = sent,
    late' = late,
    unchangedGhosts,
  }

  action deleteBranch = nondet id = threads.keys().oneOf()
    setBranch(id, { ...threads.get(id), state: Gone })

  action moveBranch = nondet id = threads.keys().oneOf()
    nondet board = BOARDS.oneOf()
    setBranch(id, { ...threads.get(id), board: board })

  action step = any { send, arrive, writeLateLink, deleteSource, moveSource, deleteBranch, moveBranch }

  /** A retry makes no second thread, and with it no second link. */
  val oneThreadPerKey = KEYS.exclude(Set(0)).forall(key => threads.keys().filter(id => threads.get(id).key == key).size() <= 1)

  /** No thread that asked for a source is without its link. */
  val neverHalfWritten = threads.keys() == links.keys()

  /** A retry of a thread that was written gets that thread, whatever became of the source. */
  val resendIsNeverRefused = not(refusedResend)

  /** No link is made to a source that is already gone. */
  val linkedOnlyLive = not(linkedGone)

  /** Neither side shows the other once it was deleted. */
  val shownAreLive = origins.forall(_ => source.state == Live) and branches.forall(id => isLive(id))

  /** Both sides show the link, or neither does. */
  val bothOrNeither = origins == branches

  /** A move cuts nothing, and the link leads to the board the thread is on now. */
  val shownOnCurrentBoard = origins.forall(id => shownSourceBoard(id) == source.board) and branches.forall(id => shownBranchBoard(id) == threads.get(id).board)

  val safety = oneThreadPerKey and neverHalfWritten and resendIsNeverRefused and linkedOnlyLive and shownAreLive and bothOrNeither and shownOnCurrentBoard

  /** Witness: two threads left the same post. */
  val neverTwoBranches = branches.size() < 2

  /** Witness: a resend arrives after the source was deleted. */
  val neverResentAfterDelete = not(resentAfterDelete)

  /** Witness: a new branch meets a source deleted since it was read. */
  val neverRefused = not(refusedNew)

  /** Witness: a side was moved after the link was made, and is still shown. */
  val neverMovedWhileShown = branches.forall(id => links.get(id).sourceBoard == source.board and links.get(id).branchBoard == threads.get(id).board)
}

module correct {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = true).*
}

module bugLinkAfterBatch {
  import threadBranch(ATOMIC = false, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = true).*
}

module bugKeyTrustsRead {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = false, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = true).*
}

module bugSourceBeforeKey {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = false, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = true).*
}

module bugSourceTrustsRead {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = false, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = true).*
}

module bugOriginShowsDeleted {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = false, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = true).*
}

module bugBranchesShowDeleted {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = false, BOARD_READ_NOW = true).*
}

module bugKeepsOldBoard {
  import threadBranch(ATOMIC = true, KEY_CHECKED_INSIDE = true, KEY_BEFORE_SOURCE = true, SOURCE_CHECKED_INSIDE = true, ORIGIN_CHECKS_LIVE = true, BRANCHES_CHECK_LIVE = true, BOARD_READ_NOW = false).*
}
