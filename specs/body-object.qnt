// -*- mode: Bluespec; -*-
/**
 * Long post bodies in R2 (design spec §5; apps/web/src/server/services/post/body-object.ts).
 *
 * A body over 64 KiB is PUT to R2 as bodies/{ulid} before the numbering batch. The batch then either commits a post
 * that references the key, or fails (THREAD_FULL, a UNIQUE rollback, D1 down): the driver asks for a compensating
 * DELETE through waitUntil, which can fail or never run (the isolate dies). The Cron lists bodies/ and deletes every
 * object that no post references and that is older than a grace period. The sweep reads D1 and R2 first and deletes
 * later, so a batch can commit in between: the grace period must outlast any write (a request cannot run longer than
 * WRITE_DEADLINE after its PUT).
 *
 * Mirrors body-object.ts 1:1:
 *   Obj variants                      <-> BodyObject (staged / committed / orphaned{object})
 *   commit / fail                     <-> transition() cases committed / failed
 *   compensate                        <-> running fx(orphaned{requested}) and dispatching objectDeleted on success
 *   sweepRead + sweepDelete           <-> fromListing() (unreferenced and older than the grace = orphaned{requested}) and its fx
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/body-object.qnt
 *   mise exec -- quint run specs/body-object.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30            # holds
 *   mise exec -- quint run specs/body-object.qnt --main=bugNoGrace --invariant=referencedBodiesExist --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/body-object.qnt --main=correct --invariant=neverCompensated --max-samples 10000                  # violated by design (witness)
 *   mise exec -- quint run specs/body-object.qnt --main=correct --invariant=neverSwept --max-samples 10000                        # violated by design (witness)
 *   mise exec -- quint run specs/body-object.qnt --main=correct --invariant=neverCommitted --max-samples 10000                    # violated by design (witness)
 */
module bodyObject {
  /** Ticks a sweep waits after the PUT before an unreferenced object counts as orphaned. */
  const SWEEP_GRACE: int

  type Mark = Requested | Done
  type Obj = Staged(int) | Committed | Orphaned(Mark)

  pure val IDS = Set(1, 2, 3)
  /** A write commits within this many ticks of its PUT, or not at all. */
  pure val WRITE_DEADLINE = 2
  pure val MAX_CLOCK = 8

  var obj: int -> Obj
  /** Ghost: when the object was PUT (R2's `uploaded`). */
  var putAt: int -> int
  /** Ghost: whether R2 still holds the object. */
  var inR2: int -> bool
  /** Ghost: whether a committed post references the key. */
  var referenced: int -> bool
  /** Objects a sweep read as unreferenced and old, not deleted yet. */
  var sweeping: Set[int]
  var clock: int

  // --- transition() ---
  pure def transitionCommitted(o: Obj): Obj = match o {
    | Staged(_) => Committed
    | Committed => o
    | Orphaned(_) => o
  }

  pure def transitionFailed(o: Obj): Obj = match o {
    | Staged(_) => Orphaned(Requested)
    | Committed => o
    | Orphaned(_) => o
  }

  pure def transitionObjectDeleted(o: Obj): Obj = match o {
    | Staged(_) => o
    | Committed => o
    | Orphaned(_) => Orphaned(Done)
  }

  pure def isStaged(o: Obj): bool = match o { | Staged(_) => true | _ => false }
  pure def isRequested(o: Obj): bool = match o { | Orphaned(m) => m == Requested | _ => false }

  action unchangedGhosts = all { putAt' = putAt, inR2' = inR2, referenced' = referenced }

  action init = all {
    obj' = Map(),
    putAt' = Map(),
    inR2' = Map(),
    referenced' = Map(),
    sweeping' = Set(),
    clock' = 0,
  }

  pure def committable(o: Obj, p: int, now: int): bool = isStaged(o) and now - p < WRITE_DEADLINE
  def sweepable(i: int): bool = inR2.get(i) and not(referenced.get(i)) and clock - putAt.get(i) >= SWEEP_GRACE

  action putBody = {
    nondet id = IDS.oneOf()
    all {
      not(obj.keys().contains(id)),
      obj' = obj.put(id, Staged(clock)),
      putAt' = putAt.put(id, clock),
      inR2' = inR2.put(id, true),
      referenced' = referenced.put(id, false),
      sweeping' = sweeping, clock' = clock,
    }
  }

  /** The numbering batch commits a post holding the key (only while the request is alive). */
  action commit = all {
    obj.keys().exists(i => committable(obj.get(i), putAt.get(i), clock)),
    nondet id = obj.keys().filter(i => committable(obj.get(i), putAt.get(i), clock)).oneOf()
    all {
      obj' = obj.set(id, transitionCommitted(obj.get(id))),
      referenced' = referenced.set(id, true),
      putAt' = putAt, inR2' = inR2, sweeping' = sweeping, clock' = clock,
    }
  }

  /** The batch failed: the object is orphaned and a compensating DELETE is requested. */
  action batchFails = all {
    obj.keys().exists(i => isStaged(obj.get(i))),
    nondet id = obj.keys().filter(i => isStaged(obj.get(i))).oneOf()
    all {
      obj' = obj.set(id, transitionFailed(obj.get(id))),
      unchangedGhosts, sweeping' = sweeping, clock' = clock,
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
      putAt' = putAt, referenced' = referenced, sweeping' = sweeping, clock' = clock,
    }
  }

  /** The Cron lists R2 and reads D1: unreferenced objects older than the grace are orphans. */
  action sweepRead = all {
    obj.keys().exists(i => sweepable(i)),
    nondet id = obj.keys().filter(i => sweepable(i)).oneOf()
    all {
      sweeping' = sweeping.union(Set(id)),
      obj' = obj, unchangedGhosts, clock' = clock,
    }
  }

  /** The Cron's DELETE, some time after its read. */
  action sweepDelete = all {
    sweeping != Set(),
    nondet id = sweeping.oneOf()
    all {
      inR2' = inR2.set(id, false),
      sweeping' = sweeping.exclude(Set(id)),
      obj' = obj, putAt' = putAt, referenced' = referenced, clock' = clock,
    }
  }


  action tick = all {
    clock < MAX_CLOCK,
    clock' = clock + 1,
    obj' = obj, unchangedGhosts, sweeping' = sweeping,
  }

  action step = any { putBody, commit, batchFails, compensate, sweepRead, sweepDelete, tick, tick }

  // --- invariants ---
  /** A post never points at a body R2 no longer holds. */
  val referencedBodiesExist = obj.keys().forall(id => referenced.get(id) implies inR2.get(id))
  /** The marker says done only after R2 really dropped the object. */
  val doneOnlyWhenGone = obj.keys().forall(id => match obj.get(id) { | Orphaned(m) => m == Done implies not(inR2.get(id)) | _ => true })
  val safety = referencedBodiesExist and doneOnlyWhenGone

  // --- reachability witnesses (violated by design) ---
  val neverCompensated = obj.keys().forall(id => obj.get(id) != Orphaned(Done))
  val neverSwept = obj.keys().forall(id => inR2.get(id) or obj.get(id) == Orphaned(Done))
  val neverCommitted = obj.keys().forall(id => not(referenced.get(id)))
}

module correct {
  import bodyObject(SWEEP_GRACE = 2).*
}

module bugNoGrace {
  import bodyObject(SWEEP_GRACE = 0).*
}
