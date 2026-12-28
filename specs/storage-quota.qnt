// -*- mode: Bluespec; -*-
/**
 * Per-principal storage quota (feature-request design §7.5, §7.6).
 *
 * used(p) is read from the rows every time, with no counter table:
 *   SUM(attachments.bytes        WHERE uploaded_by_principal = p AND object_deleted_at IS NULL)
 * + SUM(attachment_uploads.bytes WHERE uploaded_by_principal = p AND verified_at IS NULL AND cleaned_at IS NULL)
 * + SUM(posts.body_r2_bytes      WHERE principal = p AND body_r2_bytes IS NOT NULL)
 * An attachment counts while R2 still holds its object (pending, attached, or swept / deleted / retired until
 * objectDeleted lands); an open presigned session counts its declared size as a reservation until it is verified
 * (its attachments row takes over, same id and size) or cleaned (abort + delete both succeeded).
 *
 * A post body over 64 KiB counts from the numbering batch that commits its post. A deleted post keeps its body in R2, and so
 * its bytes, until the text is erased 30 days later (specs/text-erasure.qnt): that UPDATE clears body_r2_key and
 * body_r2_bytes, so the bytes stop counting while R2 still holds the object, until the sweep of bodies/ deletes it
 * (specs/body-object.qnt). In between a principal can hold more than the quota by what waits for the sweep, and no more.
 * The bodies stored before the column, and the old ones moved to R2 (specs/body-archive.qnt), have no recorded size and
 * count as 0 (left out here).
 *
 * Admission is one conditional statement per path, each a single D1 statement (D1 runs statements one at a time):
 *   issue  — upload_attachment({ size }): `INSERT INTO attachment_uploads … SELECT … WHERE used(p) + ?bytes <= ?quota`;
 *   direct — upload_attachment({ url | base64 }): the same shape on attachments (at most 1 GiB, never retained).
 *   body   — post / create_thread: the first statement of the numbering batch (the bump, or the thread INSERT) carries the
 *            same condition; an inline body has none, so a full quota still lets a principal write short posts.
 * issue and direct also ask pending(p) < PENDING_CAP in the same statement: uploads no post uses yet, plus sessions not
 * verified nor cleaned (PENDING_UPLOAD_LIMIT). complete swaps one for the other, so it never raises the count.
 * 0 rows is STORAGE_QUOTA_EXCEEDED (the driver aborts the multipart upload / deletes the object; not modelled).
 * complete re-checks used(p) against the quota at the end of the inspection, then saves (read, then save; not inside
 * one statement). That is safe because complete cannot raise usage: the actual size equals the declared size (the
 * size check) and the reservation becomes the attachments row, so used(p) is the same before and after. The re-check
 * refuses (overQuota) only when the quota was lowered after the issue, which this model leaves out (it never lowers
 * the quota; quotaHolds would be false by design right after a lowering).
 * Sizes are small integers: LARGE stands for 1 GiB (files over it retire), QUOTA for STORAGE_QUOTA_BYTES.
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/storage-quota.qnt
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=safety --max-samples 30000 --max-steps 30                 # holds
 *   mise exec -- quint run specs/storage-quota.qnt --main=bugCheckThenInsert --invariant=quotaHolds --max-samples 10000                # violated (bug instance)
 *   mise exec -- quint run specs/storage-quota.qnt --main=bugCheckThenInsert --invariant=pendingHolds --max-samples 20000              # violated (bug instance)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverPendingFull --max-samples 10000                    # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=bugCountVerified --invariant=noDoubleCount --max-samples 10000               # violated (bug instance)
 *   mise exec -- quint run specs/storage-quota.qnt --main=bugBodiesUncounted --invariant=quotaHolds --max-samples 10000                # violated (bug instance)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverBodyStored --max-samples 10000                     # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverErasedSwept --max-samples 10000 --max-steps 30      # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverOverQuotaUnswept --max-samples 10000 --max-steps 30 # violated by design (witness: erased bytes wait for the sweep beside new ones)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverRefused --max-samples 10000                         # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverExactlyFull --max-samples 10000                     # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverVerified --max-samples 10000                        # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverCleaned --max-samples 10000                         # violated by design (witness)
 *   mise exec -- quint run specs/storage-quota.qnt --main=correct --invariant=neverRetiredFreed --max-samples 10000 --max-steps 30     # violated by design (witness)
 */
module storageQuota {
  /** false models reading used(p) in one statement and INSERTing in another (check, then insert). */
  const ATOMIC_ADMISSION: bool
  /** false models the session term without `verified_at IS NULL`, so a verified session counts next to its row. */
  const SKIP_VERIFIED: bool
  /** false models long post bodies that go to R2 without a check and outside used(p). */
  const COUNT_BODIES: bool

  type Mark = Requested | Done
  type SessionState = Issued | Verified | Rejected(Mark) | Expired(Mark)
  type Session = { by: str, bytes: int, state: SessionState }
  type Cause = Sweep | Delete | Retire
  type Phase = Pending | Attached | Removing(Cause) | ObjectGone
  type Attachment = { by: str, bytes: int, phase: Phase }
  /** Erased(Requested): the row lost its key and size, and the object waits for the sweep. */
  type BodyState = Stored | Erased(Mark)
  type Body = { by: str, bytes: int, state: BodyState }
  type Path = Presigned | Direct | InPost
  /** A request that read used(p) and passed, waiting for its separate INSERT (only when not ATOMIC_ADMISSION). */
  type Admitted = { id: int, by: str, bytes: int, path: Path }

  pure val IDS = Set(1, 2, 3, 4, 5)
  pure val PRINCIPALS = Set("p", "q")
  pure val QUOTA = 4
  pure val LARGE = 2
  /** MAX_PENDING_UPLOADS_PER_PRINCIPAL. */
  pure val PENDING_CAP = 3
  pure val PRESIGNED_BYTES = Set(1, 2, 3)
  /** url / base64 uploads stop at min(MAX_ATTACHMENT_BYTES, 1 GiB). */
  pure val DIRECT_BYTES = Set(1, 2)
  pure val BODY_BYTES = Set(1)

  var sessions: int -> Session
  var atts: int -> Attachment
  var bodies: int -> Body
  var admitted: Set[Admitted]
  /** Ghost: bytes R2 holds or a session reserves for each admitted id, and whose they are. */
  var held: int -> int
  var holder: int -> str
  /** Ghosts for witnesses. */
  var refused: bool
  var retiredFreed: bool

  // --- used(p): the three SUMs ---
  pure def attachmentCounted(a: Attachment): bool = a.phase != ObjectGone
  pure def sessionCounted(s: Session): bool = match s.state {
    | Issued => true
    | Verified => not(SKIP_VERIFIED)
    | Rejected(m) => m == Requested
    | Expired(m) => m == Requested
  }
  pure def usedOf(ss: int -> Session, ats: int -> Attachment, bs: int -> Body, p: str): int =
    ats.keys().fold(0, (acc, id) => if (ats.get(id).by == p and attachmentCounted(ats.get(id))) acc + ats.get(id).bytes else acc)
    + ss.keys().fold(0, (acc, id) => if (ss.get(id).by == p and sessionCounted(ss.get(id))) acc + ss.get(id).bytes else acc)
    + bs.keys().fold(0, (acc, id) => if (COUNT_BODIES and bs.get(id).by == p and bs.get(id).state == Stored) acc + bs.get(id).bytes else acc)
  def used(p: str): int = usedOf(sessions, atts, bodies, p)
  /** Uploads waiting for a post: rows not attached nor removed, and sessions that still hold their multipart upload. */
  def pending(p: str): int =
    atts.keys().filter(id => atts.get(id).by == p and atts.get(id).phase == Pending).size()
    + sessions.keys().filter(id => sessions.get(id).by == p and sessions.get(id).state != Verified and sessionCounted(sessions.get(id))).size()
  def heldBy(p: str): int = held.keys().fold(0, (acc, id) => if (holder.get(id) == p) acc + held.get(id) else acc)

  /** What R2 holds of erased bodies: no row counts it any more. */
  def unsweptBy(p: str): int =
    bodies.keys().fold(0, (acc, id) => if (bodies.get(id).by == p and bodies.get(id).state == Erased(Requested)) acc + bodies.get(id).bytes else acc)

  def fresh(id: int): bool = not(sessions.keys().contains(id)) and not(atts.keys().contains(id)) and not(bodies.keys().contains(id)) and admitted.forall(a => a.id != id)

  action unchangedWitnesses = all { refused' = refused, retiredFreed' = retiredFreed }

  action init = all {
    sessions' = Map(),
    atts' = Map(),
    bodies' = Map(),
    admitted' = Set(),
    held' = Map(),
    holder' = Map(),
    refused' = false,
    retiredFreed' = false,
  }

  /** The row that one admitted request writes. */
  action insertRow(a: Admitted): bool = all {
    match a.path {
      | Presigned => all { sessions' = sessions.put(a.id, { by: a.by, bytes: a.bytes, state: Issued }), atts' = atts, bodies' = bodies }
      | Direct => all { atts' = atts.put(a.id, { by: a.by, bytes: a.bytes, phase: Pending }), sessions' = sessions, bodies' = bodies }
      | InPost => all { bodies' = bodies.put(a.id, { by: a.by, bytes: a.bytes, state: Stored }), sessions' = sessions, atts' = atts }
    },
    held' = held.put(a.id, a.bytes),
    holder' = holder.put(a.id, a.by),
  }

  /** upload_attachment: the conditional INSERT, or (bug) the read whose INSERT comes later. */
  action admit(path: Path, bytes: int, id: int, by: str): bool = {
    val fits = used(by) + bytes <= QUOTA or (path == InPost and not(COUNT_BODIES))
    val ok = fits and (path == InPost or pending(by) < PENDING_CAP)
    val a = { id: id, by: by, bytes: bytes, path: path }
    all {
      fresh(id),
      if (ATOMIC_ADMISSION) all {
        if (ok) insertRow(a) else all { sessions' = sessions, atts' = atts, bodies' = bodies, held' = held, holder' = holder },
        admitted' = admitted,
      } else all {
        admitted' = if (ok) admitted.union(Set(a)) else admitted,
        sessions' = sessions, atts' = atts, bodies' = bodies, held' = held, holder' = holder,
      },
      refused' = (refused or not(ok)),
      retiredFreed' = retiredFreed,
    }
  }

  action issue = {
    nondet id = IDS.oneOf()
    nondet by = PRINCIPALS.oneOf()
    nondet bytes = PRESIGNED_BYTES.oneOf()
    admit(Presigned, bytes, id, by)
  }

  action direct = {
    nondet id = IDS.oneOf()
    nondet by = PRINCIPALS.oneOf()
    nondet bytes = DIRECT_BYTES.oneOf()
    admit(Direct, bytes, id, by)
  }

  /** post / create_thread with a body over 64 KiB. */
  action writeBody = {
    nondet id = IDS.oneOf()
    nondet by = PRINCIPALS.oneOf()
    nondet bytes = BODY_BYTES.oneOf()
    admit(InPost, bytes, id, by)
  }

  /** The separate INSERT of a check-then-insert request: no condition left. */
  action insertAdmitted = all {
    admitted != Set(),
    nondet a = admitted.oneOf()
    all { insertRow(a), admitted' = admitted.exclude(Set(a)), unchangedWitnesses },
  }

  /** complete_attachment_upload's save at the end of the inspection: verified + the attachments row, or rejected (overQuota or bad bytes). */
  action complete = all {
    sessions.keys().exists(id => sessions.get(id).state == Issued),
    nondet id = sessions.keys().filter(i => sessions.get(i).state == Issued).oneOf()
    nondet good = Set(true, false).oneOf()
    val s = sessions.get(id)
    val ok = good and used(s.by) - s.bytes + s.bytes <= QUOTA
    all {
      sessions' = sessions.set(id, { ...s, state: if (ok) Verified else Rejected(Requested) }),
      atts' = if (ok) atts.put(id, { by: s.by, bytes: s.bytes, phase: Pending }) else atts,
      held' = held, holder' = holder, admitted' = admitted, bodies' = bodies, unchangedWitnesses,
    }
  }

  action expire = all {
    sessions.keys().exists(id => sessions.get(id).state == Issued),
    nondet id = sessions.keys().filter(i => sessions.get(i).state == Issued).oneOf()
    all {
      sessions' = sessions.set(id, { ...sessions.get(id), state: Expired(Requested) }),
      atts' = atts, held' = held, holder' = holder, admitted' = admitted, bodies' = bodies, unchangedWitnesses,
    }
  }

  pure def needsCleanup(s: Session): bool = match s.state {
    | Rejected(m) => m == Requested
    | Expired(m) => m == Requested
    | _ => false
  }
  pure def cleaned(st: SessionState): SessionState = match st {
    | Rejected(_) => Rejected(Done)
    | Expired(_) => Expired(Done)
    | _ => st
  }

  /** The Cron's abort + delete for a rejected / expired session; cleaned_at only when both succeeded. */
  action cleanup = all {
    sessions.keys().exists(id => needsCleanup(sessions.get(id))),
    nondet id = sessions.keys().filter(i => needsCleanup(sessions.get(i))).oneOf()
    nondet ok = Set(true, false).oneOf()
    all {
      sessions' = if (ok) sessions.set(id, { ...sessions.get(id), state: cleaned(sessions.get(id).state) }) else sessions,
      held' = if (ok) held.set(id, 0) else held,
      atts' = atts, holder' = holder, admitted' = admitted, bodies' = bodies, unchangedWitnesses,
    }
  }

  /** The attachment lifecycle, reduced to what moves the count (specs/attachment-lifecycle.qnt has the rest). */
  pure def nextPhase(a: Attachment, event: Cause): Phase = match a.phase {
    | Pending => match event { | Retire => Pending | _ => Removing(event) }
    | Attached => match event { | Sweep => Attached | Delete => Removing(Delete) | Retire => if (a.bytes > LARGE) Removing(Retire) else Attached }
    | Removing(_) => a.phase
    | ObjectGone => a.phase
  }

  action attach = all {
    atts.keys().exists(id => atts.get(id).phase == Pending),
    nondet id = atts.keys().filter(i => atts.get(i).phase == Pending).oneOf()
    all {
      atts' = atts.set(id, { ...atts.get(id), phase: Attached }),
      sessions' = sessions, held' = held, holder' = holder, admitted' = admitted, bodies' = bodies, unchangedWitnesses,
    }
  }

  /** sweep (pending past its TTL), moderation delete, or retire (attached, over LARGE, past retain_until). */
  action remove = all {
    atts.keys() != Set(),
    nondet id = atts.keys().oneOf()
    nondet event = Set(Sweep, Delete, Retire).oneOf()
    all {
      atts' = atts.set(id, { ...atts.get(id), phase: nextPhase(atts.get(id), event) }),
      sessions' = sessions, held' = held, holder' = holder, admitted' = admitted, bodies' = bodies, unchangedWitnesses,
    }
  }

  pure def isRemoving(a: Attachment): bool = match a.phase { | Removing(_) => true | _ => false }

  /** fx(... object: requested) = deleteObject; on success object_deleted_at is set and the bytes stop counting. */
  action objectDeleted = all {
    atts.keys().exists(id => isRemoving(atts.get(id))),
    nondet id = atts.keys().filter(i => isRemoving(atts.get(i))).oneOf()
    nondet ok = Set(true, false).oneOf()
    all {
      atts' = if (ok) atts.set(id, { ...atts.get(id), phase: ObjectGone }) else atts,
      held' = if (ok) held.set(id, 0) else held,
      retiredFreed' = (retiredFreed or (ok and atts.get(id).phase == Removing(Retire))),
      sessions' = sessions, bodies' = bodies, holder' = holder, admitted' = admitted, refused' = refused,
    }
  }

  /** The text of a post deleted long enough ago is erased (text-erasure-sql.ts). */
  action eraseBody = all {
    bodies.keys().exists(id => bodies.get(id).state == Stored),
    nondet id = bodies.keys().filter(i => bodies.get(i).state == Stored).oneOf()
    all {
      bodies' = bodies.set(id, { ...bodies.get(id), state: Erased(Requested) }),
      sessions' = sessions, atts' = atts, held' = held, holder' = holder, admitted' = admitted, unchangedWitnesses,
    }
  }

  /** The sweep deletes the object that no post names; a failed delete is asked again by the next one. */
  action sweepBody = all {
    bodies.keys().exists(id => bodies.get(id).state == Erased(Requested)),
    nondet id = bodies.keys().filter(i => bodies.get(i).state == Erased(Requested)).oneOf()
    nondet ok = Set(true, false).oneOf()
    all {
      bodies' = if (ok) bodies.set(id, { ...bodies.get(id), state: Erased(Done) }) else bodies,
      held' = if (ok) held.set(id, 0) else held,
      sessions' = sessions, atts' = atts, holder' = holder, admitted' = admitted, unchangedWitnesses,
    }
  }

  action step = any { issue, issue, direct, writeBody, insertAdmitted, complete, expire, cleanup, attach, remove, objectDeleted, eraseBody, sweepBody }

  // --- invariants ---
  /** A principal never holds or reserves more than its quota, besides erased bodies that wait for the sweep. */
  val quotaHolds = PRINCIPALS.forall(p => heldBy(p) - unsweptBy(p) <= QUOTA)
  /** No id is counted both as a session and as an attachments row. */
  val noDoubleCount = IDS.forall(id => not(
    sessions.keys().contains(id) and sessionCounted(sessions.get(id)) and atts.keys().contains(id) and attachmentCounted(atts.get(id))
  ))
  /** used(p) and the erased bodies that wait for the sweep are exactly what the principal holds or reserves. */
  val usedIsHeld = PRINCIPALS.forall(p => used(p) + unsweptBy(p) == heldBy(p))
  /** No principal keeps more than PENDING_CAP uploads without a post. */
  val pendingHolds = PRINCIPALS.forall(p => pending(p) <= PENDING_CAP)
  val safety = pendingHolds and quotaHolds and noDoubleCount and usedIsHeld

  // --- reachability witnesses (violated by design) ---
  val neverRefused = not(refused)
  /** Exactly the quota is admitted. */
  val neverExactlyFull = PRINCIPALS.forall(p => heldBy(p) < QUOTA)
  val neverPendingFull = PRINCIPALS.forall(p => pending(p) < PENDING_CAP)
  val neverBodyStored = bodies.keys() == Set()
  val neverErasedSwept = bodies.keys().forall(id => bodies.get(id).state != Erased(Done))
  /** Erasing makes room before the sweep does, so R2 can hold more than the quota for a while. */
  val neverOverQuotaUnswept = PRINCIPALS.forall(p => heldBy(p) <= QUOTA)
  val neverVerified = sessions.keys().forall(id => sessions.get(id).state != Verified)
  val neverCleaned = sessions.keys().forall(id => not(sessions.get(id).state == Rejected(Done) or sessions.get(id).state == Expired(Done)))
  /** A retired large file's object is deleted and its bytes stop counting. */
  val neverRetiredFreed = not(retiredFreed)
}

module correct {
  import storageQuota(ATOMIC_ADMISSION = true, SKIP_VERIFIED = true, COUNT_BODIES = true).*
}

module bugCheckThenInsert {
  import storageQuota(ATOMIC_ADMISSION = false, SKIP_VERIFIED = true, COUNT_BODIES = true).*
}

module bugCountVerified {
  import storageQuota(ATOMIC_ADMISSION = true, SKIP_VERIFIED = false, COUNT_BODIES = true).*
}

module bugBodiesUncounted {
  import storageQuota(ATOMIC_ADMISSION = true, SKIP_VERIFIED = true, COUNT_BODIES = false).*
}
