// -*- mode: Bluespec; -*-
/**
 * Attachment lifecycle (design spec §4, §5, §8.1; packages/domain/src/attachment-lifecycle.ts).
 *
 * upload_attachment creates a pending upload owned by its principal that expires after a TTL. create_thread / post
 * attach up to 4 uploads to a new post in two steps, like the driver:
 *   check  — checkAttachable() on the rows read for the request (each pending, unexpired, uploaded by the caller);
 *   commit — the D1 batch: `UPDATE attachments SET attached_at = ? WHERE id IN (…) AND attached_at IS NULL AND
 *            uploaded_by_principal = ? AND created_at > now - TTL` succeeds only when changes() = n; otherwise the
 *            whole write rolls back. Anything (another post, the sweep, the TTL) can happen between the two.
 * The Cron sweep removes pending uploads past their expiry; moderation deletes any of them. Both leave the object
 * marker `Requested` until R2 really dropped the object (deleteObject can fail; the Cron retries requested rows).
 * TTL and the clock are small integers.
 *
 * Mirrors attachment-lifecycle.ts 1:1:
 *   Att variants                                     <-> AttachmentLifecycle (pending{uploadedBy} / attached / swept{object} / deleted{object})
 *   transitionAttach / transitionSweep / transitionDelete / transitionObjectDeleted <-> transition() cases attach / sweep / delete / objectDeleted
 *   attachable                                       <-> checkAttachable()
 *   deleteObject                                     <-> running fx(swept | deleted with object: requested) and dispatching objectDeleted on success
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/attachment-lifecycle.qnt
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                        # holds
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=bugSweepIgnoresState --invariant=attachedNeverSwept --max-samples 10000           # violated (bug instance)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=bugCommitTrustsCheck --invariant=eachAttachmentInAtMostOnePost --max-samples 10000 # violated (bug instance)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=bugIgnoreOwner --invariant=postsUseOwnUploads --max-samples 10000                 # violated (bug instance)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=bugDeleteObjectOnce --invariant=objectDoneOnlyWhenGone --max-samples 10000        # violated (bug instance)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverSwept --max-samples 10000                                # violated by design (witness)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverAttached --max-samples 10000                             # violated by design (witness)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverFourAttached --max-samples 10000                         # violated by design (witness)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverCommitRejected --max-samples 10000                       # violated by design (witness)
 *   mise exec -- quint run specs/attachment-lifecycle.qnt --main=correct --invariant=neverObjectGone --max-samples 10000                           # violated by design (witness)
 */
module attachmentLifecycle {
  /** false models a sweep that deletes by age alone, without looking at the state. */
  const SWEEP_CHECKS_STATE: bool
  /** false models a commit that trusts the check and updates without the attached_at / TTL / owner conditions. */
  const COMMIT_RECHECKS: bool
  /** false models checkAttachable without the uploaded_by_principal check. */
  const OWNER_CHECK: bool
  /** false models sweep / delete marking the object gone at once, as if the R2 delete could not fail. */
  const OBJECT_MARKER: bool

  type Obj = Requested | Done
  type Att = Pending({ expiresAt: int, by: str }) | Attached(int) | Swept(Obj) | Deleted({ at: int, object: Obj })
  type Write = { post: int, ids: Set[int], by: str }

  pure val IDS = Set(1, 2, 3, 4, 5, 6)
  pure val POSTS = Set(1, 2, 3)
  pure val PRINCIPALS = Set("p", "q")
  pure val TTL = 2
  pure val MAX_PER_POST = 4
  pure val MAX_CLOCK = 6

  /** Uploaded attachments by id. */
  var att: int -> Att
  /** Ghost: who uploaded each attachment. */
  var uploader: int -> str
  /** Ghost: whether R2 really dropped the object. */
  var objectGone: int -> bool
  /** Attachments of each created post (set once, when the post is written). */
  var postAtts: int -> Set[int]
  /** Ghost: the principal of each created post. */
  var postBy: int -> str
  /** Checked writes waiting for their batch. */
  var checked: Set[Write]
  /** Ghost: whether the last commit was rolled back, for a witness. */
  var lastRejected: bool
  var clock: int

  pure def initialObject: Obj = if (OBJECT_MARKER) Requested else Done

  // --- transition() ---
  pure def transitionAttach(a: Att, now: int): Att = match a {
    | Pending(p) => if (now < p.expiresAt) Attached(now) else a
    | Attached(_) => a
    | Swept(_) => a
    | Deleted(_) => a
  }

  pure def transitionSweep(a: Att, now: int): Att = match a {
    | Pending(p) => if (now >= p.expiresAt) Swept(initialObject) else a
    | Attached(_) => a
    | Swept(_) => a
    | Deleted(_) => a
  }

  pure def transitionDelete(a: Att, at: int): Att = match a {
    | Pending(_) => Deleted({ at: at, object: initialObject })
    | Attached(_) => Deleted({ at: at, object: initialObject })
    | Swept(_) => a
    | Deleted(_) => a
  }

  pure def transitionObjectDeleted(a: Att): Att = match a {
    | Pending(_) => a
    | Attached(_) => a
    | Swept(_) => Swept(Done)
    | Deleted(d) => Deleted({ ...d, object: Done })
  }

  pure def ownedBy(a: Att, by: str): bool = match a {
    | Pending(p) => p.by == by or not(OWNER_CHECK)
    | _ => true
  }

  // --- checkAttachable(): at most 4, every one pending, unexpired and uploaded by the caller ---
  pure def attachable(atts: int -> Att, ids: Set[int], now: int, by: str): bool =
    ids.size() <= MAX_PER_POST and ids.forall(id => atts.keys().contains(id) and ownedBy(atts.get(id), by) and transitionAttach(atts.get(id), now) != atts.get(id))

  pure def requestedObject(a: Att): bool = match a {
    | Swept(o) => o == Requested
    | Deleted(d) => d.object == Requested
    | _ => false
  }

  pure def objectDone(a: Att): bool = match a {
    | Swept(o) => o == Done
    | Deleted(d) => d.object == Done
    | _ => false
  }

  action unchangedObjects = all { uploader' = uploader, objectGone' = objectGone }
  action unchangedPosts = all { postAtts' = postAtts, postBy' = postBy }

  action init = all {
    att' = Map(),
    uploader' = Map(),
    objectGone' = Map(),
    postAtts' = Map(),
    postBy' = Map(),
    checked' = Set(),
    lastRejected' = false,
    clock' = 0,
  }

  action upload = {
    nondet id = IDS.oneOf()
    nondet by = PRINCIPALS.oneOf()
    all {
      not(att.keys().contains(id)),
      att' = att.put(id, Pending({ expiresAt: clock + TTL, by: by })),
      uploader' = uploader.put(id, by),
      objectGone' = objectGone.put(id, false),
      unchangedPosts, checked' = checked, lastRejected' = lastRejected, clock' = clock,
    }
  }

  action tick = all {
    clock < MAX_CLOCK,
    clock' = clock + 1,
    att' = att, unchangedObjects, unchangedPosts, checked' = checked, lastRejected' = lastRejected,
  }

  /** create_thread / post with attachment_ids: the read and checkAttachable(); a rejected write changes nothing. */
  action check = {
    nondet post = POSTS.oneOf()
    nondet by = PRINCIPALS.oneOf()
    nondet ids = att.keys().powerset().oneOf()
    all {
      not(postAtts.keys().contains(post)),
      checked.forall(w => w.post != post),
      ids != Set(),
      checked' = if (attachable(att, ids, clock, by)) checked.union(Set({ post: post, ids: ids, by: by })) else checked,
      att' = att, unchangedObjects, unchangedPosts, lastRejected' = lastRejected, clock' = clock,
    }
  }

  /** The D1 batch of a checked write: all of its uploads or none. */
  action commit = all {
    checked != Set(),
    nondet w = checked.oneOf()
    val ok = if (COMMIT_RECHECKS) attachable(att, w.ids, clock, w.by) else true
    all {
      checked' = checked.exclude(Set(w)),
      lastRejected' = not(ok),
      if (ok) all {
        att' = w.ids.fold(att, (acc, id) => acc.set(id, if (COMMIT_RECHECKS) transitionAttach(acc.get(id), clock) else Attached(clock))),
        postAtts' = postAtts.put(w.post, w.ids),
        postBy' = postBy.put(w.post, w.by),
      } else all { att' = att, unchangedPosts },
      unchangedObjects, clock' = clock,
    }
  }

  action sweep = all {
    att.keys() != Set(),
    nondet id = att.keys().oneOf()
    all {
      att' = att.set(id, if (SWEEP_CHECKS_STATE) transitionSweep(att.get(id), clock) else Swept(initialObject)),
      unchangedObjects, unchangedPosts, checked' = checked, lastRejected' = lastRejected, clock' = clock,
    }
  }

  action delete = all {
    att.keys() != Set(),
    nondet id = att.keys().oneOf()
    all {
      att' = att.set(id, transitionDelete(att.get(id), clock)),
      unchangedObjects, unchangedPosts, checked' = checked, lastRejected' = lastRejected, clock' = clock,
    }
  }

  /** fx(swept | deleted, object requested) = deleteObject; R2 may fail and the Cron retries. */
  action deleteObject = all {
    att.keys().exists(id => requestedObject(att.get(id))),
    nondet id = att.keys().filter(i => requestedObject(att.get(i))).oneOf()
    nondet ok = Set(true, false).oneOf()
    all {
      if (ok) all {
        att' = att.set(id, transitionObjectDeleted(att.get(id))),
        objectGone' = objectGone.set(id, true),
      } else all { att' = att, objectGone' = objectGone },
      uploader' = uploader, unchangedPosts, checked' = checked, lastRejected' = lastRejected, clock' = clock,
    }
  }

  action step = any { upload, upload, tick, check, check, commit, commit, sweep, delete, deleteObject }

  // --- invariants ---
  val attachedNeverSwept = postAtts.keys().forall(p => postAtts.get(p).forall(id => match att.get(id) { | Swept(_) => false | _ => true }))
  val atMostFourPerPost = postAtts.keys().forall(p => postAtts.get(p).size() <= MAX_PER_POST)
  val postAttachmentsStayAttached = postAtts.keys().forall(p => postAtts.get(p).forall(id => match att.get(id) {
    | Attached(_) => true
    | Deleted(_) => true
    | Pending(_) => false
    | Swept(_) => false
  }))
  val eachAttachmentInAtMostOnePost = postAtts.keys().forall(p => postAtts.keys().forall(q => p == q or postAtts.get(p).intersect(postAtts.get(q)) == Set()))
  val postsUseOwnUploads = postAtts.keys().forall(p => postAtts.get(p).forall(id => uploader.get(id) == postBy.get(p)))
  /** The marker says done only after R2 really dropped the object; until then the Cron retries. */
  val objectDoneOnlyWhenGone = att.keys().forall(id => objectDone(att.get(id)) implies objectGone.get(id))
  val safety = attachedNeverSwept and atMostFourPerPost and postAttachmentsStayAttached and eachAttachmentInAtMostOnePost and postsUseOwnUploads and objectDoneOnlyWhenGone

  // --- reachability witnesses (violated by design) ---
  val neverSwept = att.keys().forall(id => match att.get(id) { | Swept(_) => false | _ => true })
  val neverAttached = postAtts.keys() == Set()
  val neverFourAttached = postAtts.keys().forall(p => postAtts.get(p).size() < MAX_PER_POST)
  val neverCommitRejected = not(lastRejected)
  val neverObjectGone = att.keys().forall(id => not(objectGone.get(id)))
}

module correct {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = true, COMMIT_RECHECKS = true, OWNER_CHECK = true, OBJECT_MARKER = true).*
}

module bugSweepIgnoresState {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = false, COMMIT_RECHECKS = true, OWNER_CHECK = true, OBJECT_MARKER = true).*
}

module bugCommitTrustsCheck {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = true, COMMIT_RECHECKS = false, OWNER_CHECK = true, OBJECT_MARKER = true).*
}

module bugIgnoreOwner {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = true, COMMIT_RECHECKS = true, OWNER_CHECK = false, OBJECT_MARKER = true).*
}

module bugDeleteObjectOnce {
  import attachmentLifecycle(SWEEP_CHECKS_STATE = true, COMMIT_RECHECKS = true, OWNER_CHECK = true, OBJECT_MARKER = false).*
}
