// -*- mode: Bluespec; -*-
/**
 * Large uploads through R2 presigned multipart (design spec §5; packages/domain/src/attachment-upload.ts).
 *
 * upload_attachment({ size }) creates an R2 multipart upload for files/{id}, records an upload session `issued`
 * with an expiry, and hands out one presigned UploadPart URL per part. The bot PUTs the parts straight to R2, then
 * calls complete_attachment_upload. The completer first claims the session (a guarded UPDATE: `completing` with
 * the claim time), then
 *   complete — R2 CompleteMultipartUpload; when the upload is already gone (an earlier completer finished it and
 *              died), HEAD the key instead;
 *   commit   — a D1 batch guarded by the claim: `verified` plus the attachments row when the object passed the
 *              checks (size, kind, denylist), `rejected` (object delete requested) when it did not, back to `issued`
 *              when the parts were not there yet (the bot may fix them and retry).
 * A completer can die anywhere; after LEASE another call may claim the session again, but only before the expiry, so
 * every session settles by its expiry plus LEASE (file-object.qnt SESSION_SPAN). A call that cannot claim a session
 * past its expiry sweeps it itself. The Cron expires sessions past their expiry (a claimed one only once its lease
 * ran out) and, for `expired` / `rejected`, aborts the multipart upload and then deletes the object, the delete
 * running even when the abort failed; the cleanup is done only once both succeeded, and the Cron retries until then. An abandoned multipart upload whose session
 * INSERT never landed is aborted by the driver at once and by R2's lifecycle after 7 days (not modelled).
 *
 * Mirrors attachment-upload.ts 1:1:
 *   Session variants                                  <-> UploadSession (issued / completing / verified / rejected{cleanup} / expired{cleanup})
 *   claim / commit (released, verified, rejected) / sweep / cleanup <-> transition() cases claim / released / verdict / sweep / cleaned
 *   complete                                          <-> fx(completing) = finish, run by the driver
 *   cleanup                                           <-> fx(rejected | expired with cleanup requested) = abortMultipart, deleteObject
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/attachment-upload.qnt
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=safety --max-samples 100000 --max-steps 30                           # holds
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugCommitUnverified --invariant=attachableOnlyVerified --max-samples 10000            # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugNoHeadFallback --invariant=retryKeepsVerdict --max-samples 10000                   # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugCommitUnguarded --invariant=attachableOnlyVerified --max-samples 100000 --max-steps 30                # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugDeleteBeforeAbort --invariant=cleanedLeavesNothing --max-samples 100000 --max-steps 30             # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugSignAnyUpload --invariant=partsBelongToTheirUpload --max-samples 10000            # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugReclaimAfterExpiry --invariant=claimsBeforeExpiry --max-samples 100000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=bugCleanedDespiteFailedAbort --invariant=cleanedLeavesNothing --max-samples 100000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverVerified --max-samples 10000                                 # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverRejected --max-samples 10000                                 # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverExpiredAndCleaned --max-samples 10000                        # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverReclaimed --max-samples 10000                                # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverReleased --max-samples 10000                                 # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverVerifiedAfterRetry --max-samples 10000                       # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverExpiredByCall --max-samples 10000                            # violated by design (witness)
 *   mise exec -- quint run specs/attachment-upload.qnt --main=correct --invariant=neverDeletedDespiteFailedAbort --max-samples 10000                # violated by design (witness)
 */
module attachmentUpload {
  /** false models a commit that writes `verified` without looking at the checks. */
  const VERIFY_BEFORE_COMMIT: bool
  /** false models a completer that treats "upload already gone" as a missing object instead of reading the key. */
  const HEAD_FALLBACK: bool
  /** false models a commit that writes its verdict without the claim guard (state and claim time). */
  const COMMIT_GUARDED: bool
  /** false models a cleanup that deletes the object before it aborts the multipart upload. */
  const ABORT_FIRST: bool
  /** false models a sweep that expires a claimed session at its expiry, while its completer may still run. */
  const SWEEP_WAITS_FOR_LEASE: bool
  /** false models presigning an UploadPart URL for whichever upload the request names. */
  const SIGN_OWN_UPLOAD: bool
  /** false models a claim that takes over a dead completer's session after its expiry. */
  const RECLAIM_BEFORE_EXPIRY: bool
  /** false models a cleanup that marks itself done after the delete although the abort failed. */
  const DONE_ONLY_IF_BOTH: bool

  type Mark = Requested | Done
  type Session = Issued(int) | Completing({ since: int, expiresAt: int }) | Verified | Rejected({ reason: str, cleanup: Mark }) | Expired(Mark)
  /** What a completer learned from R2: the object (good or not), no parts yet, or nothing at the key. */
  type Verdict = Good | Bad | NoParts | Missing
  type Phase = Claimed | Learned(Verdict)
  type Completer = { id: int, since: int, phase: Phase }
  /** A part PUT through a presigned URL: the upload the URL names and the attachment it was issued for. */
  type Part = { upload: int, issuedFor: int }
  type Upload = { key: int, parts: Set[Part] }

  pure val IDS = Set(1, 2)
  pure val TTL = 3
  pure val LEASE = 2
  pure val MAX_CLOCK = 7

  /** Each attachment's upload id and key (files/{id}) are its own; the row holds both. */
  pure def uploadOf(id: int): int = id + 10
  pure def keyOf(id: int): int = id

  var session: int -> Session
  /** R2: multipart uploads in progress, by upload id. */
  var uploads: int -> Upload
  /** R2: objects by key, and whether their bytes pass the checks. */
  var objects: int -> bool
  /** attachments rows (what checkAttachable can see). */
  var attachable: Set[int]
  /** Running complete_attachment_upload calls. */
  var completers: Set[Completer]
  /** Ghost: the verdicts each id's complete calls answered with. */
  var answers: int -> Set[str]
  /** Ghost: whether the bot sent bytes that fail the checks. */
  var badBytes: int -> bool
  /** Ghost: the verdict R2 really holds once the upload completed. */
  var completedAs: int -> str
  /** Ghost: witnesses. */
  var reclaimed: bool
  /** Cleanups between their two steps. */
  var cleaning: Set[int]
  /** Cleanups between their two steps whose abort failed. */
  var abortFailed: Set[int]
  /** Ghost: witnesses. */
  var expiredByCall: bool
  var deletedDespiteAbort: bool
  var released: bool
  var clock: int

  pure def answerOf(v: Verdict): str = match v {
    | Good => "verified"
    | Bad => "rejected"
    | NoParts => "retry"
    | Missing => "missing"
  }

  // --- transition() ---
  pure def transitionClaim(s: Session, now: int): Session = match s {
    | Issued(expiresAt) => if (now < expiresAt) Completing({ since: now, expiresAt: expiresAt }) else s
    | Completing(c) => if ((now < c.expiresAt or not(RECLAIM_BEFORE_EXPIRY)) and now - c.since >= LEASE) Completing({ since: now, expiresAt: c.expiresAt }) else s
    | Verified => s
    | Rejected(_) => s
    | Expired(_) => s
  }

  pure def transitionVerdict(s: Session, v: Verdict): Session = match s {
    | Completing(c) => match v {
      | Good => Verified
      | Bad => Rejected({ reason: "rejected", cleanup: Requested })
      | Missing => Rejected({ reason: "missing", cleanup: Requested })
      | NoParts => Issued(c.expiresAt)
    }
    | _ => s
  }

  pure def transitionSweep(s: Session, now: int): Session = match s {
    | Issued(expiresAt) => if (now >= expiresAt) Expired(Requested) else s
    | Completing(c) => if (now >= c.expiresAt and (now - c.since >= LEASE or not(SWEEP_WAITS_FOR_LEASE))) Expired(Requested) else s
    | _ => s
  }

  pure def transitionCleaned(s: Session): Session = match s {
    | Rejected(r) => Rejected({ ...r, cleanup: Done })
    | Expired(_) => Expired(Done)
    | _ => s
  }

  pure def claimedAt(s: Session): int = match s {
    | Completing(c) => c.since
    | _ => -1
  }

  pure def cleanupRequested(s: Session): bool = match s {
    | Rejected(r) => r.cleanup == Requested
    | Expired(m) => m == Requested
    | _ => false
  }

  pure def cleanedUp(s: Session): bool = match s {
    | Rejected(r) => r.cleanup == Done
    | Expired(m) => m == Done
    | _ => false
  }

  /** The answer a call reads back from the row once the session is settled. */
  pure def storedAnswer(s: Session): str = match s {
    | Verified => "verified"
    | Rejected(r) => r.reason
    | _ => "none"
  }

  action unchangedGhosts = all { badBytes' = badBytes, completedAs' = completedAs, reclaimed' = reclaimed, released' = released, cleaning' = cleaning, abortFailed' = abortFailed, expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort }

  action init = all {
    session' = Map(),
    uploads' = Map(),
    objects' = Map(),
    attachable' = Set(),
    completers' = Set(),
    answers' = Map(),
    badBytes' = Map(),
    completedAs' = Map(),
    reclaimed' = false,
    released' = false,
    cleaning' = Set(),
    abortFailed' = Set(),
    expiredByCall' = false,
    deletedDespiteAbort' = false,
    clock' = 0,
  }

  /** upload_attachment({ size }): CreateMultipartUpload, then the session row. */
  action issue = {
    nondet id = IDS.oneOf()
    all {
      not(session.keys().contains(id)),
      session' = session.put(id, Issued(clock + TTL)),
      uploads' = uploads.put(uploadOf(id), { key: keyOf(id), parts: Set() }),
      answers' = answers.put(id, Set()),
      badBytes' = badBytes.put(id, false),
      objects' = objects, attachable' = attachable, completers' = completers,
      completedAs' = completedAs, reclaimed' = reclaimed, released' = released, cleaning' = cleaning, abortFailed' = abortFailed, expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  /** The bot PUTs a part to a presigned URL; R2 takes it only while the named upload is in progress. */
  action putPart = {
    nondet forID = session.keys().oneOf()
    nondet named = session.keys().oneOf()
    nondet bad = Set(true, false).oneOf()
    val upload = if (SIGN_OWN_UPLOAD) uploadOf(forID) else uploadOf(named)
    all {
      session.keys() != Set(),
      uploads.keys().contains(upload),
      uploads' = uploads.set(upload, { ...uploads.get(upload), parts: uploads.get(upload).parts.union(Set({ upload: upload, issuedFor: forID })) }),
      badBytes' = badBytes.set(forID, badBytes.get(forID) or bad),
      session' = session, objects' = objects, attachable' = attachable, completers' = completers, answers' = answers,
      completedAs' = completedAs, reclaimed' = reclaimed, released' = released, cleaning' = cleaning, abortFailed' = abortFailed, expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  /** complete_attachment_upload: the guarded claim. A call that finds no claim to take answers from the row. */
  action claim = {
    nondet id = session.keys().oneOf()
    val after = transitionClaim(session.get(id), clock)
    val wasClaimed = match session.get(id) { | Completing(_) => true | _ => false }
    all {
      session.keys() != Set(),
      if (after != session.get(id)) all {
        session' = session.set(id, after),
        completers' = completers.union(Set({ id: id, since: clock, phase: Claimed })),
        reclaimed' = (reclaimed or wasClaimed),
        answers' = answers,
        expiredByCall' = expiredByCall,
      } else all {
        // No claim: the call sweeps the session itself (expired past its expiry), then answers from the row.
        session' = session.set(id, transitionSweep(session.get(id), clock)),
        expiredByCall' = (expiredByCall or transitionSweep(session.get(id), clock) != session.get(id)),
        completers' = completers, reclaimed' = reclaimed,
        answers' = if (storedAnswer(session.get(id)) == "none") answers else answers.set(id, answers.get(id).union(Set(storedAnswer(session.get(id))))),
      },
      uploads' = uploads, objects' = objects, attachable' = attachable,
      badBytes' = badBytes, completedAs' = completedAs, released' = released, cleaning' = cleaning, abortFailed' = abortFailed, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  pure def objectVerdict(good: bool): Verdict = if (good) Good else Bad

  /** fx(completing) = finish, first half: CompleteMultipartUpload, or HEAD when the upload is gone. */
  action complete = {
    nondet c = completers.oneOf()
    val upload = uploadOf(c.id)
    val key = keyOf(c.id)
    val inProgress = uploads.keys().contains(upload)
    val hasParts = inProgress and uploads.get(upload).parts != Set()
    val good = not(badBytes.get(c.id))
    all {
      completers != Set(),
      c.phase == Claimed,
      clock - c.since < LEASE,
      val learned =
        if (hasParts) objectVerdict(good)
        else if (inProgress) NoParts
        else if (HEAD_FALLBACK and objects.keys().contains(key)) objectVerdict(objects.get(key))
        else Missing
      all {
        completers' = completers.exclude(Set(c)).union(Set({ ...c, phase: Learned(learned) })),
        uploads' = if (hasParts) uploads.keys().exclude(Set(upload)).mapBy(u => uploads.get(u)) else uploads,
        objects' = if (hasParts) objects.put(key, good) else objects,
        completedAs' = if (hasParts) completedAs.put(c.id, answerOf(objectVerdict(good))) else completedAs,
      },
      session' = session, attachable' = attachable, answers' = answers,
      badBytes' = badBytes, reclaimed' = reclaimed, released' = released, cleaning' = cleaning, abortFailed' = abortFailed, expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  pure def verdictOf(v: Verdict): Verdict = if (VERIFY_BEFORE_COMMIT) v else match v { | Bad => Good | _ => v }

  /** fx(completing) = finish, second half: the D1 batch guarded by the claim, then the answer. */
  action commit = {
    nondet c = completers.oneOf()
    val owned = claimedAt(session.get(c.id)) == c.since
    all {
      completers != Set(),
      match c.phase { | Learned(_) => true | Claimed => false },
      val v = match c.phase { | Learned(l) => verdictOf(l) | Claimed => Missing }
      val wins = if (COMMIT_GUARDED) owned else true
      val after = transitionVerdict(if (COMMIT_GUARDED) session.get(c.id) else Completing({ since: c.since, expiresAt: clock + 1 }), v)
      all {
        session' = if (wins) session.set(c.id, after) else session,
        attachable' = if (wins and after == Verified) attachable.union(Set(c.id)) else attachable,
        answers' =
          if (v == NoParts) answers
          else if (wins) answers.set(c.id, answers.get(c.id).union(Set(answerOf(v))))
          else if (storedAnswer(session.get(c.id)) == "none") answers
          else answers.set(c.id, answers.get(c.id).union(Set(storedAnswer(session.get(c.id))))),
        released' = (released or (wins and v == NoParts)),
      },
      completers' = completers.exclude(Set(c)),
      uploads' = uploads, objects' = objects, badBytes' = badBytes, completedAs' = completedAs, reclaimed' = reclaimed, cleaning' = cleaning, abortFailed' = abortFailed, expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  /** A completer dies (timeout, isolate stopped) at any point. */
  action crash = {
    nondet c = completers.oneOf()
    all {
      completers != Set(),
      completers' = completers.exclude(Set(c)),
      session' = session, uploads' = uploads, objects' = objects, attachable' = attachable, answers' = answers,
      unchangedGhosts, clock' = clock,
    }
  }

  action sweep = {
    nondet id = session.keys().oneOf()
    all {
      session.keys() != Set(),
      session' = session.set(id, transitionSweep(session.get(id), clock)),
      uploads' = uploads, objects' = objects, attachable' = attachable, completers' = completers, answers' = answers,
      unchangedGhosts, clock' = clock,
    }
  }

  /** fx(rejected | expired, cleanup requested), first step: abort the multipart upload, which may fail (or, in the bug, delete the object). */
  action cleanupFirst = {
    nondet id = session.keys().filter(i => cleanupRequested(session.get(i)) and not(cleaning.contains(i))).oneOf()
    nondet abortOK = Set(true, false).oneOf()
    val aborted = ABORT_FIRST and abortOK
    all {
      session.keys().exists(i => cleanupRequested(session.get(i)) and not(cleaning.contains(i))),
      cleaning' = cleaning.union(Set(id)),
      abortFailed' = if (ABORT_FIRST and not(abortOK)) abortFailed.union(Set(id)) else abortFailed.exclude(Set(id)),
      uploads' = if (aborted) uploads.keys().exclude(Set(uploadOf(id))).mapBy(u => uploads.get(u)) else uploads,
      objects' = if (ABORT_FIRST) objects else objects.keys().exclude(Set(keyOf(id))).mapBy(k => objects.get(k)),
      session' = session, attachable' = attachable, completers' = completers, answers' = answers,
      badBytes' = badBytes, completedAs' = completedAs, reclaimed' = reclaimed, released' = released,
      expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  /** Second step (runs after a failed abort too), then `cleaned` only when the abort succeeded: the marker turns done. */
  action cleanupSecond = {
    nondet id = cleaning.oneOf()
    val failedAbort = abortFailed.contains(id)
    all {
      cleaning != Set(),
      cleaning' = cleaning.exclude(Set(id)),
      abortFailed' = abortFailed.exclude(Set(id)),
      uploads' = if (ABORT_FIRST) uploads else uploads.keys().exclude(Set(uploadOf(id))).mapBy(u => uploads.get(u)),
      objects' = if (ABORT_FIRST) objects.keys().exclude(Set(keyOf(id))).mapBy(k => objects.get(k)) else objects,
      session' = if (failedAbort and DONE_ONLY_IF_BOTH) session else session.set(id, transitionCleaned(session.get(id))),
      deletedDespiteAbort' = (deletedDespiteAbort or failedAbort),
      attachable' = attachable, completers' = completers, answers' = answers,
      badBytes' = badBytes, completedAs' = completedAs, reclaimed' = reclaimed, released' = released, expiredByCall' = expiredByCall, clock' = clock,
    }
  }

  /** The second step fails: the marker stays requested (the Cron retries). */
  action cleanupFails = {
    nondet id = cleaning.oneOf()
    all {
      cleaning != Set(),
      cleaning' = cleaning.exclude(Set(id)),
      abortFailed' = abortFailed.exclude(Set(id)),
      session' = session, uploads' = uploads, objects' = objects, attachable' = attachable, completers' = completers, answers' = answers,
      badBytes' = badBytes, completedAs' = completedAs, reclaimed' = reclaimed, released' = released,
      expiredByCall' = expiredByCall, deletedDespiteAbort' = deletedDespiteAbort, clock' = clock,
    }
  }

  action tick = all {
    clock < MAX_CLOCK,
    clock' = clock + 1,
    session' = session, uploads' = uploads, objects' = objects, attachable' = attachable, completers' = completers, answers' = answers,
    unchangedGhosts,
  }

  action step = any { issue, putPart, putPart, claim, claim, complete, commit, crash, sweep, cleanupFirst, cleanupSecond, cleanupFails, tick }

  // --- invariants ---
  /** Only an upload whose stored bytes passed the checks gets an attachments row. */
  val attachableOnlyVerified = attachable.forall(id => session.get(id) == Verified and objects.keys().contains(keyOf(id)) and objects.get(keyOf(id)))
  /** Every call answers the same verdict for one upload, however often it is retried. */
  val oneVerdictPerUpload = answers.keys().forall(id => answers.get(id).size() <= 1)
  /** A retry after a lost answer reports what R2 holds, never "missing" for a completed object. */
  val retryKeepsVerdict = answers.keys().forall(id => answers.get(id).contains("missing") implies not(completedAs.keys().contains(id)))
  /** A cleaned-up session leaves neither the object nor the multipart upload. */
  val cleanedLeavesNothing = session.keys().forall(id => cleanedUp(session.get(id)) implies (not(objects.keys().contains(keyOf(id))) and not(uploads.keys().contains(uploadOf(id)))))
  /** A part lands only in the upload of the attachment its URL was issued for. */
  val partsBelongToTheirUpload = uploads.keys().forall(u => uploads.get(u).parts.forall(p => uploadOf(p.issuedFor) == u))
  /** No claim at or past the expiry: a session settles within its expiry plus LEASE (file-object.qnt SESSION_SPAN). */
  val claimsBeforeExpiry = session.keys().forall(id => match session.get(id) { | Completing(c) => c.since < c.expiresAt | _ => true })
  val safety = attachableOnlyVerified and oneVerdictPerUpload and retryKeepsVerdict and cleanedLeavesNothing and partsBelongToTheirUpload and claimsBeforeExpiry

  // --- reachability witnesses (violated by design) ---
  val neverVerified = attachable == Set()
  val neverRejected = session.keys().forall(id => match session.get(id) { | Rejected(_) => false | _ => true })
  val neverExpiredAndCleaned = session.keys().forall(id => session.get(id) != Expired(Done))
  val neverReclaimed = not(reclaimed)
  val neverReleased = not(released)
  val neverVerifiedAfterRetry = not(reclaimed and attachable != Set())
  val neverExpiredByCall = not(expiredByCall)
  val neverDeletedDespiteFailedAbort = not(deletedDespiteAbort)
}

module correct {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = true, COMMIT_GUARDED = true, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = true).*
}

module bugCommitUnverified {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = false, HEAD_FALLBACK = true, COMMIT_GUARDED = true, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = true).*
}

module bugNoHeadFallback {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = false, COMMIT_GUARDED = true, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = true).*
}

module bugCommitUnguarded {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = true, COMMIT_GUARDED = false, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = true).*
}

module bugDeleteBeforeAbort {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = true, COMMIT_GUARDED = true, ABORT_FIRST = false, SWEEP_WAITS_FOR_LEASE = false, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = true).*
}

module bugSignAnyUpload {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = true, COMMIT_GUARDED = true, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = false, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = true).*
}

module bugReclaimAfterExpiry {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = true, COMMIT_GUARDED = true, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = false, DONE_ONLY_IF_BOTH = true).*
}

module bugCleanedDespiteFailedAbort {
  import attachmentUpload(VERIFY_BEFORE_COMMIT = true, HEAD_FALLBACK = true, COMMIT_GUARDED = true, ABORT_FIRST = true, SWEEP_WAITS_FOR_LEASE = true, SIGN_OWN_UPLOAD = true, RECLAIM_BEFORE_EXPIRY = true, DONE_ONLY_IF_BOTH = false).*
}
