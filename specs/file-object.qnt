// -*- mode: Bluespec; -*-
/**
 * Attachment objects in R2 (design spec §5; apps/web/src/server/services/attachment/file-object.ts).
 *
 * upload_attachment streams the bytes to R2 as files/{ulid} first and INSERTs the attachments row after. The upload
 * either inserts the row (owned), is refused after the PUT (the kind check failed: a compensating DELETE is requested
 * through waitUntil, which can fail or never run), or dies between the PUT and the INSERT (D1 down, the isolate
 * stops): then nothing will ever delete the object. The Cron walks files/ and deletes every object that no
 * attachments row owns and that is older than a grace period. It reads R2 and D1 first and deletes later, so an
 * INSERT can commit in between: the grace must outlast any upload (a request cannot run longer than UPLOAD_DEADLINE
 * after its PUT). Rows are never deleted (swept / deleted rows keep their key; their object is the attachment
 * lifecycle's to drop), so "owned" only ever turns on.
 *
 * Presigned multipart uploads (specs/attachment-upload.qnt) make their object at CompleteMultipartUpload, and R2 may
 * date it from when the multipart upload was created: up to SESSION_SPAN (the session TTL plus the complete lease;
 * no claim starts at or past the expiry, attachment-upload.qnt claimsBeforeExpiry) before it exists. The row follows within UPLOAD_DEADLINE of the completion, so the grace must outlast both.
 *
 * Mirrors file-object.ts 1:1:
 *   Obj variants                      <-> FileObject (staged / owned / orphaned{object})
 *   insert / refuse                   <-> transition() cases owned / refused
 *   compensate                        <-> running fx(orphaned{requested}) and dispatching objectDeleted on success
 *   sweepRead + sweepDelete           <-> fromListing() (unowned and older than the grace = orphaned{requested}) and its fx
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/file-object.qnt
 *   mise exec -- quint run specs/file-object.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30            # holds
 *   mise exec -- quint run specs/file-object.qnt --main=bugNoGrace --invariant=ownedObjectsExist --max-samples 10000             # violated (bug instance)
 *   mise exec -- quint run specs/file-object.qnt --main=bugGraceIgnoresSessions --invariant=ownedObjectsExist --max-samples 100000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/file-object.qnt --main=correct --invariant=neverMultipart --max-samples 10000                   # violated by design (witness)
 *   mise exec -- quint run specs/file-object.qnt --main=correct --invariant=neverSwept --max-samples 10000                       # violated by design (witness)
 *   mise exec -- quint run specs/file-object.qnt --main=correct --invariant=neverCompensated --max-samples 10000                 # violated by design (witness)
 *   mise exec -- quint run specs/file-object.qnt --main=correct --invariant=neverOwned --max-samples 10000                       # violated by design (witness)
 */
module fileObject {
  /** Ticks a sweep waits after the PUT before an unowned object counts as orphaned. */
  const SWEEP_GRACE: int

  type Mark = Requested | Done
  type Obj = Staged(int) | Owned | Orphaned(Mark)

  pure val IDS = Set(1, 2, 3)
  /** An upload inserts its row within this many ticks of its PUT, or never. */
  pure val UPLOAD_DEADLINE = 2
  /** How much earlier than its completion R2 may date a multipart object (session TTL + lease). */
  pure val SESSION_SPAN = 1
  pure val MAX_CLOCK = 8

  var obj: int -> Obj
  /** Ghost: when the object was PUT (R2's `uploaded`). */
  var putAt: int -> int
  /** Ghost: whether R2 still holds the object. */
  var inR2: int -> bool
  /** Ghost: whether an attachments row holds the key. */
  var owned: int -> bool
  /** Objects a sweep read as unowned and old, not deleted yet. */
  var sweeping: Set[int]
  /** Ghost: some object came from CompleteMultipartUpload. */
  var multipart: bool
  var clock: int

  // --- transition() ---
  pure def transitionOwned(o: Obj): Obj = match o {
    | Staged(_) => Owned
    | Owned => o
    | Orphaned(_) => o
  }

  pure def transitionRefused(o: Obj): Obj = match o {
    | Staged(_) => Orphaned(Requested)
    | Owned => o
    | Orphaned(_) => o
  }

  pure def transitionObjectDeleted(o: Obj): Obj = match o {
    | Staged(_) => o
    | Owned => o
    | Orphaned(_) => Orphaned(Done)
  }

  pure def isStaged(o: Obj): bool = match o { | Staged(_) => true | _ => false }
  pure def isRequested(o: Obj): bool = match o { | Orphaned(m) => m == Requested | _ => false }

  action unchangedGhosts = all { putAt' = putAt, inR2' = inR2, owned' = owned }

  action init = all {
    obj' = Map(),
    putAt' = Map(),
    inR2' = Map(),
    owned' = Map(),
    sweeping' = Set(),
    multipart' = false,
    clock' = 0,
  }

  /** The request that stored the object (Staged holds when) can still insert its row. */
  pure def insertable(o: Obj, now: int): bool = match o { | Staged(at) => now - at < UPLOAD_DEADLINE | _ => false }
  def sweepable(i: int): bool = inR2.get(i) and not(owned.get(i)) and clock - putAt.get(i) >= SWEEP_GRACE

  action putObject = {
    nondet id = IDS.oneOf()
    all {
      not(obj.keys().contains(id)),
      obj' = obj.put(id, Staged(clock)),
      putAt' = putAt.put(id, clock),
      inR2' = inR2.put(id, true),
      owned' = owned.put(id, false),
      sweeping' = sweeping, multipart' = multipart, clock' = clock,
    }
  }

  /** complete_attachment_upload: the object appears now, but R2 may date it from the multipart upload's creation. */
  action completeMultipart = {
    nondet id = IDS.oneOf()
    nondet age = 0.to(SESSION_SPAN).oneOf()
    all {
      not(obj.keys().contains(id)),
      clock >= age,
      obj' = obj.put(id, Staged(clock)),
      putAt' = putAt.put(id, clock - age),
      inR2' = inR2.put(id, true),
      owned' = owned.put(id, false),
      multipart' = true,
      sweeping' = sweeping, clock' = clock,
    }
  }

  /** The upload inserts its row (only while the request is alive). */
  action insert = all {
    obj.keys().exists(i => insertable(obj.get(i), clock)),
    nondet id = obj.keys().filter(i => insertable(obj.get(i), clock)).oneOf()
    all {
      obj' = obj.set(id, transitionOwned(obj.get(id))),
      owned' = owned.set(id, true),
      putAt' = putAt, inR2' = inR2, sweeping' = sweeping, multipart' = multipart, clock' = clock,
    }
  }

  /** The kind check refused the bytes: no row, a compensating DELETE is requested. */
  action refuse = all {
    obj.keys().exists(i => isStaged(obj.get(i))),
    nondet id = obj.keys().filter(i => isStaged(obj.get(i))).oneOf()
    all {
      obj' = obj.set(id, transitionRefused(obj.get(id))),
      unchangedGhosts, sweeping' = sweeping, multipart' = multipart, clock' = clock,
    }
  }

  /** fx(orphaned{requested}) = deleteObject through waitUntil; R2 may fail. */
  action compensate = all {
    obj.keys().exists(i => isRequested(obj.get(i))),
    nondet id = obj.keys().filter(i => isRequested(obj.get(i))).oneOf()
    nondet ok = Set(true, false).oneOf()
    all {
      if (ok) all { obj' = obj.set(id, transitionObjectDeleted(obj.get(id))), inR2' = inR2.set(id, false) }
      else all { obj' = obj, inR2' = inR2 },
      putAt' = putAt, owned' = owned, sweeping' = sweeping, multipart' = multipart, clock' = clock,
    }
  }

  /** The Cron lists R2 and reads D1: unowned objects older than the grace are orphans. */
  action sweepRead = all {
    obj.keys().exists(i => sweepable(i)),
    nondet id = obj.keys().filter(i => sweepable(i)).oneOf()
    all {
      sweeping' = sweeping.union(Set(id)),
      obj' = obj, unchangedGhosts, multipart' = multipart, clock' = clock,
    }
  }

  /** The Cron's DELETE, some time after its read. */
  action sweepDelete = all {
    sweeping != Set(),
    nondet id = sweeping.oneOf()
    all {
      inR2' = inR2.set(id, false),
      sweeping' = sweeping.exclude(Set(id)),
      obj' = obj, putAt' = putAt, owned' = owned, multipart' = multipart, clock' = clock,
    }
  }

  action tick = all {
    clock < MAX_CLOCK,
    multipart' = multipart,
    clock' = clock + 1,
    obj' = obj, unchangedGhosts, sweeping' = sweeping,
  }

  action step = any { putObject, completeMultipart, insert, refuse, compensate, sweepRead, sweepDelete, tick, tick }

  // --- invariants ---
  /** An attachments row never points at an object R2 no longer holds. */
  val ownedObjectsExist = obj.keys().forall(id => owned.get(id) implies inR2.get(id))
  /** The marker says done only after R2 really dropped the object. */
  val doneOnlyWhenGone = obj.keys().forall(id => match obj.get(id) { | Orphaned(m) => m == Done implies not(inR2.get(id)) | _ => true })
  val safety = ownedObjectsExist and doneOnlyWhenGone

  // --- reachability witnesses (violated by design) ---
  /** An upload that died between PUT and INSERT is collected by the Cron. */
  val neverSwept = obj.keys().forall(id => inR2.get(id) or obj.get(id) == Orphaned(Done))
  val neverCompensated = obj.keys().forall(id => obj.get(id) != Orphaned(Done))
  val neverOwned = obj.keys().forall(id => not(owned.get(id)))
  val neverMultipart = not(multipart and obj.keys().exists(id => owned.get(id)))
}

module correct {
  import fileObject(SWEEP_GRACE = 3).*
}

/** A grace that covers a request but not a presigned session (R2 dates the object from the session's start). */
module bugGraceIgnoresSessions {
  import fileObject(SWEEP_GRACE = 2).*
}

module bugNoGrace {
  import fileObject(SWEEP_GRACE = 0).*
}
