// -*- mode: Bluespec; -*-
/**
 * One digest per thread, rewritten by any bot (docs/superpowers/plans/2026-12-24-thread-digest.md).
 *
 * A writer names the version it replaces. The service reads (decide), then writes in one D1 batch: a conditional INSERT
 * and a prune. Between the two, another writer can commit, an admin can delete a post or a version, and posts arrive.
 * A deletion takes its time first and commits later, so its time says nothing about which of the two committed first.
 * A request can be handled again at any time (a resend after a lost answer). The current digest is the newest version
 * that no admin removed, so removing a bad one brings the one before it back. A removed row stays for good: it is the
 * record of the removal, and what refuses a resend of the same request.
 *
 * Mirrors packages/domain/src/thread-digest.ts and apps/web/src/server/{services/thread-digest,repositories/thread-digests-sql.ts}:
 *   rows                   <-> thread_digests (version, replaces, covers_to_no, source_nos, principal, created_at, deleted_at)
 *   handle                 <-> threadDigest.write up to decideDigestWrite: duplicate, conflict, or go on to the write
 *   commit                 <-> insertDigestSQL + pruneDigestsSQL (one batch); no row inserted = decide again, i.e. handle
 *   told                   <-> already_deleted_nos of the answer, read in the batch of the write
 *   removeOne / removeAll  <-> delete_thread_digest; startDelete + deletePost <-> delete_post (its time, then its UPDATE)
 *   flags(row)             <-> deleted_nos, worked out on every read
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-digest.qnt
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=safety --max-samples 40000 --max-steps 25                      # holds
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=safety --step=rewriteStep --max-samples 40000 --max-steps 40 # holds
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=safety --step=removeStep --max-samples 40000 --max-steps 40  # holds
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugNoBaseCheck --invariant=noSilentOverwrite --max-samples 40000 --max-steps 25     # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugNoResendCheck --invariant=resendStoredOnce --max-samples 40000 --max-steps 25    # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugConflictFirst --invariant=resendAnswered --max-samples 40000 --max-steps 25      # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugReusedVersion --invariant=versionsNeverReused --max-samples 40000 --max-steps 25 # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugDeadSource --invariant=sourcesLiveWhenWritten --max-samples 40000 --max-steps 25 # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugStoredFlag --invariant=deletionsFlagged --max-samples 40000 --max-steps 25       # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=safety --step=deleteStep --max-samples 40000 --max-steps 25  # holds
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugToldFromRead --invariant=deletionsReported --step=deleteStep --max-samples 40000 --max-steps 25 # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugDeletionBackdated --invariant=deletionsReported --step=deleteStep --max-samples 40000 --max-steps 25 # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugPrunesReplaced --invariant=undoKept --step=rewriteStep --max-samples 40000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=bugPrunesRemoved --invariant=removalsKept --step=removeStep --max-samples 40000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=neverConflict --max-samples 40000 --max-steps 25                # violated by design (witness)
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=neverDuplicate --max-samples 40000 --max-steps 25               # violated by design (witness)
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=neverRestored --step=removeStep --max-samples 40000 --max-steps 25 # violated by design (witness)
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=neverPruned --step=rewriteStep --max-samples 40000 --max-steps 40 # violated by design (witness)
 *   mise exec -- quint run specs/thread-digest.qnt --main=correct --invariant=neverLostRace --max-samples 40000 --max-steps 25                # violated by design (witness)
 */
module threadDigest {
  /** false: the INSERT trusts the version the service read. */
  const INSERT_CHECKS_BASE: bool
  /** false: a request is not recognised when it is handled again. */
  const KNOWS_RESEND: bool
  /** false: the stale check answers before the resend check. */
  const RESEND_FIRST: bool
  /** false: the next version counts from the current one, not from every version ever given. */
  const COUNTS_REMOVED: bool
  /** false: the INSERT trusts the posts the service read. */
  const INSERT_CHECKS_SOURCES: bool
  /** false: the flag is stored with the version instead of worked out when it is read. */
  const FLAGS_ON_READ: bool
  /** false: the prune may drop the version just replaced. */
  const KEEPS_REPLACED: bool
  /** false: removed versions count towards the cap and go first. */
  const KEEPS_REMOVED: bool
  /** false: the answer lists the deleted posts that the service read before it wrote. */
  const TOLD_AT_COMMIT: bool
  /** false: a deletion keeps the time it took, even when a digest with a later time was stored meanwhile. */
  const DELETION_AFTER_DIGESTS: bool

  /** MAX_DIGEST_VERSIONS, small enough to reach. */
  pure val CAP = 3
  pure val MAX_NO = 3
  pure val NOS = 1.to(MAX_NO)
  pure val PRINCIPALS = Set(1, 2)

  type Request = { id: int, by: int, base: int, covers: int, sources: Set[int] }
  type Row = { version: int, req: Request, at: int, done: int, removed: bool, storedFlags: Set[int], told: Set[int] }

  type State = {
    rows: Set[Row],
    sent: Set[Request],
    /** Requests past the decision, with the time they took for created_at and the deleted posts they read. */
    writing: Set[{ req: Request, at: int, read: Set[int] }],
    /** Deletions that took their time and did not commit yet. */
    deleting: Set[{ no: int, at: int }],
    lastNo: int,
    /** 0 while the post is live. */
    deletedAt: int -> int,
    /** When the deletion committed; 0 while the post is live. */
    deletedDone: int -> int,
    clock: int,
    // Ghosts.
    issued: Set[int],
    everRemoved: Set[int],
    overwrote: bool,
    reused: bool,
    deadSource: bool,
    refusedOwn: bool,
    conflicted: bool,
    duplicated: bool,
    restored: bool,
    pruned: bool,
    lostRace: bool,
  }

  var s: State

  pure def maxOf(xs: Set[int]): int = xs.fold(0, (a, b) => if (a > b) a else b)
  pure def currentOf(rows: Set[Row]): int = maxOf(rows.filter(r => not(r.removed)).map(r => r.version))
  pure def knows(rows: Set[Row], q: Request): bool = KNOWS_RESEND and rows.exists(r => r.req == q)
  pure def isLive(st: State, no: int): bool = no >= 1 and no <= st.lastNo and st.deletedAt.get(no) == 0
  pure def fits(st: State, q: Request): bool = q.covers <= st.lastNo and q.sources != Set() and q.sources.forall(no => no <= q.covers)
  pure def sourcesLive(st: State, q: Request): bool = q.sources.forall(no => isLive(st, no))

  /** What a reader is told: covered posts deleted since, and any deleted source. */
  pure def flags(st: State, r: Row): Set[int] =
    if (FLAGS_ON_READ) NOS.filter(no => no <= r.req.covers and st.deletedAt.get(no) > 0 and (st.deletedAt.get(no) >= r.at or r.req.sources.contains(no)))
    else r.storedFlags

  pure def deletedIn(st: State, q: Request): Set[int] = NOS.filter(no => no <= q.covers and st.deletedAt.get(no) > 0)

  pure def tick(st: State): State = { ...st, clock: st.clock + 1 }

  /** Which version goes first: the writer's own, then the oldest. */
  pure def pruneRank(r: Row, by: int): int = (if (r.removed) 0 else 200) + (if (r.req.by == by) 0 else 100) + r.version

  pure def prune(rows: Set[Row], q: Request, newest: int): Set[Row] = {
    val counted = rows.filter(r => not(KEEPS_REMOVED) or not(r.removed))
    val droppable = counted.filter(r => r.version != newest and (not(KEEPS_REPLACED) or r.version != q.base))
    if (counted.size() <= CAP or droppable == Set()) rows
    else rows.filter(r => not(droppable.contains(r) and droppable.forall(o => pruneRank(r, q.by) <= pruneRank(o, q.by))))
  }

  action init = s' = {
    rows: Set(), sent: Set(), writing: Set(), deleting: Set(), lastNo: 1, deletedAt: NOS.mapBy(_ => 0), deletedDone: NOS.mapBy(_ => 0), clock: 1,
    issued: Set(), everRemoved: Set(), overwrote: false, reused: false, deadSource: false, refusedOwn: false,
    conflicted: false, duplicated: false, restored: false, pruned: false, lostRace: false,
  }

  action post = all { s.lastNo < MAX_NO, s' = tick({ ...s, lastNo: s.lastNo + 1 }) }

  action startDelete = {
    nondet no = NOS.oneOf()
    all { isLive(s, no), s.deleting.forall(d => d.no != no), s' = tick({ ...s, deleting: s.deleting.union(Set({ no: no, at: s.clock })) }) }
  }

  action deletePost = {
    nondet d = s.deleting.oneOf()
    val at = if (DELETION_AFTER_DIGESTS) maxOf(s.rows.map(r => r.at).union(Set(d.at))) else d.at
    s' = tick({ ...s, deleting: s.deleting.exclude(Set(d)), deletedAt: s.deletedAt.set(d.no, at), deletedDone: s.deletedDone.set(d.no, s.clock) })
  }

  /** A bot decides on a digest: it names the current version, or an older one it read before. */
  action send = {
    nondet by = PRINCIPALS.oneOf()
    nondet base = s.issued.union(Set(0, currentOf(s.rows))).oneOf()
    nondet covers = NOS.oneOf()
    nondet sources = NOS.powerset().oneOf()
    all { s.sent.size() < 7, s' = tick({ ...s, sent: s.sent.union(Set({ id: s.sent.size() + 1, by: by, base: base, covers: covers, sources: sources })) }) }
  }

  /** One of the sends: a rewrite of the current version that links the first post. */
  action sendRewrite = {
    nondet by = PRINCIPALS.oneOf()
    all { s.sent.size() < 7, s' = tick({ ...s, sent: s.sent.union(Set({ id: s.sent.size() + 1, by: by, base: currentOf(s.rows), covers: 1, sources: Set(1) })) }) }
  }

  /** The service reads and decides. A request is handled once, or again whenever its answer was lost. */
  action handle = {
    nondet q = s.sent.oneOf()
    val current = currentOf(s.rows)
    val stale = q.base != current
    val known = knows(s.rows, q)
    val conflict = stale and (not(known) or not(RESEND_FIRST))
    all {
      s.writing.forall(w => w.req != q) or s.writing.size() < 3,
      if (conflict) s' = tick({ ...s, conflicted: true, refusedOwn: s.refusedOwn or s.rows.exists(r => r.req == q) })
      else if (known) s' = tick({ ...s, duplicated: true })
      else if (not(fits(s, q)) or not(sourcesLive(s, q))) s' = tick(s)
      else s' = tick({ ...s, writing: s.writing.union(Set({ req: q, at: s.clock, read: deletedIn(s, q) })) }),
    }
  }

  action commit = {
    nondet w = s.writing.oneOf()
    val q = w.req
    val current = currentOf(s.rows)
    val inserts = and {
      not(INSERT_CHECKS_BASE) or q.base == current,
      not(knows(s.rows, q)),
      not(INSERT_CHECKS_SOURCES) or sourcesLive(s, q),
    }
    val version = 1 + (if (COUNTS_REMOVED) maxOf(s.rows.map(r => r.version)) else current)
    val row = { version: version, req: q, at: w.at, done: s.clock, removed: false, storedFlags: NOS.filter(no => no <= q.covers and s.deletedAt.get(no) >= w.at), told: if (TOLD_AT_COMMIT) deletedIn(s, q) else w.read }
    val stored = s.rows.union(Set(row))
    val kept = prune(stored, q, version)
    if (inserts) s' = tick({
      ...s,
      rows: kept,
      writing: s.writing.exclude(Set(w)),
      issued: s.issued.union(Set(version)),
      overwrote: s.overwrote or q.base != current,
      reused: s.reused or s.issued.contains(version),
      deadSource: s.deadSource or not(sourcesLive(s, q)),
      pruned: s.pruned or kept != stored,
    })
    else s' = tick({ ...s, writing: s.writing.exclude(Set(w)), lostRace: true })
  }

  pure def withRemoved(st: State, versions: Set[int]): State = {
    val rows = st.rows.map(r => if (versions.contains(r.version)) { ...r, removed: true } else r)
    tick({ ...st, rows: rows, everRemoved: st.everRemoved.union(versions), restored: st.restored or (currentOf(rows) > 0 and currentOf(rows) < currentOf(st.rows)) })
  }

  action removeOne = {
    nondet r = s.rows.filter(row => not(row.removed)).oneOf()
    s' = withRemoved(s, Set(r.version))
  }

  action removeAll = all { currentOf(s.rows) > 0, s' = withRemoved(s, s.rows.map(r => r.version)) }

  action step = any { post, startDelete, deletePost, send, sendRewrite, handle, commit, removeOne, removeAll }

  /** Guided: rewrites only, so that the history passes the cap. */
  action rewriteStep = any { sendRewrite, handle, commit }

  /** Guided: a digest and deletions of what it covers. */
  action deleteStep = any { post, startDelete, deletePost, send, handle, commit }

  /** Guided: rewrites and removals. */
  action removeStep = any { sendRewrite, handle, commit, removeOne }

  /** A version never takes the place of one its writer did not name. */
  val noSilentOverwrite = not(s.overwrote)
  /** A resent request leaves one version. */
  val resendStoredOnce = s.rows.forall(a => s.rows.forall(b => a.req != b.req or a.version == b.version))
  /** A writer is never told "stale" about a request that is already stored. */
  val resendAnswered = not(s.refusedOwn)
  /** A version number means one text for good, so a stale writer cannot match a new one by chance. */
  val versionsNeverReused = not(s.reused)
  /** Every linked post exists and lies within the covered range, which lies within the thread. */
  val linksCovered = s.rows.forall(r => r.req.sources != Set() and r.req.covers <= s.lastNo and r.req.sources.forall(no => no >= 1 and no <= r.req.covers))
  val sourcesLiveWhenWritten = not(s.deadSource)
  /** No version, however old, is read without a hint that a post behind it was deleted after it was written. */
  val deletionsFlagged = s.rows.forall(r => NOS.forall(no =>
    (no <= r.req.covers and s.deletedAt.get(no) > 0 and (r.req.sources.contains(no) or s.deletedDone.get(no) >= r.done)) implies flags(s, r).contains(no)))
  /** A covered post that is deleted was named to the writer in its answer, or is named to every reader. */
  val deletionsReported = s.rows.forall(r => deletedIn(s, r.req).subseteq(r.told.union(flags(s, r))))
  /** What a reader can choose from; removed rows grow with the removals only. */
  val bounded = s.rows.filter(r => not(r.removed)).size() <= CAP
  /** Whatever a writer does later, the record of a removal stays, and stays a removal. */
  val removalsKept = s.everRemoved.forall(v => s.rows.exists(r => r.version == v and r.removed))
  /**
   * What the newest digest replaced is still there to go back to, unless an admin removed it. Only for the newest one ever
   * stored: once it is removed, the version that is current again may have replaced one that the cap dropped since.
   */
  val undoKept = s.rows.forall(r => r.version != maxOf(s.issued) or r.req.base == 0 or s.everRemoved.contains(r.req.base) or s.rows.exists(o => o.version == r.req.base))

  val safety = and { noSilentOverwrite, resendStoredOnce, resendAnswered, versionsNeverReused, linksCovered, sourcesLiveWhenWritten, deletionsFlagged, deletionsReported, bounded, removalsKept, undoKept }

  /** Witnesses. */
  val neverConflict = not(s.conflicted)
  val neverDuplicate = not(s.duplicated)
  val neverRestored = not(s.restored)
  val neverPruned = not(s.pruned)
  val neverLostRace = not(s.lostRace)
}

module correct {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugNoBaseCheck {
  import threadDigest(INSERT_CHECKS_BASE = false, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugNoResendCheck {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = false, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugConflictFirst {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = false, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugReusedVersion {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = false, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugDeadSource {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = false, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugStoredFlag {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = false, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugPrunesReplaced {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = false, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugPrunesRemoved {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = false, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = true).*
}

module bugToldFromRead {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = false, DELETION_AFTER_DIGESTS = true).*
}

module bugDeletionBackdated {
  import threadDigest(INSERT_CHECKS_BASE = true, KNOWS_RESEND = true, RESEND_FIRST = true, COUNTS_REMOVED = true, INSERT_CHECKS_SOURCES = true, FLAGS_ON_READ = true, KEEPS_REPLACED = true, KEEPS_REMOVED = true, TOLD_AT_COMMIT = true, DELETION_AFTER_DIGESTS = false).*
}
