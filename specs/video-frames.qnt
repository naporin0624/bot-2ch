// -*- mode: Bluespec; -*-
/**
 * Video frame sheets of an attachment (issue #6; packages/domain/src/frame-sheet.ts, apps/web/src/server/services/
 * attachment/delivery.ts, repositories/files.ts claim() / head() / owned(), services/moderation/purge.ts).
 *
 * fetch_attachment reads R2: a stored sheet (files/<id>/frames/0.jpg) is shown; a failure marker
 * (files/<id>/frames/none) means no frames while it blocks (oversize: always; a Media failure or a make that kept
 * dying: for FRAME_FAILURE_RETRY_MS, then it expires and the video may be tried again). Otherwise the fetch claims
 * files/<id>/frames/making with a conditional put; only the winner starts a make in ctx.waitUntil, racing fetches
 * answer pending. A make saves the sheet or the marker and releases the claim; a make that stops before Media (the
 * video gone, R2 failing) or whose result cannot be saved keeps the claim for its TTL so the attempt count survives. A make can also die (the waitUntil limit): its claim stays and is taken over after its TTL; each
 * takeover counts an attempt carried in the claim, and the fetch whose claim would start attempt MAX + 1 writes a
 * 'died' marker instead of a make. So a video is never sent to Media twice at once, and at most MAX times before a
 * marker blocks it.
 *
 * The purge (attachment-lifecycle deleteObject fx) deletes the object and every frames/ key, then saves
 * objectDeleted; a failure leaves the mark requested and the Cron reruns it. The file sweep deletes an unowned object
 * past the grace; a frames/ key is owned only while its row's object is not deleted, so anything a make writes after
 * the purge (the race) becomes sweepable.
 *
 * Mirrors frame-sheet.ts:
 *   request / giveUp / loseClaim          <-> transition(absent, claimed{attempt} | claimLost) → making{self} | failed{died} | making{other}
 *   save / abandon                        <-> transition(making{self}, made | mediaFailed | abandoned), fx saveSheet | saveMarker, then release (none on abandon)
 *   saveFails / giveUpFails               <-> transition(stored{pending} | failed{pending}, saveFailed): no release
 *   markerExpire                          <-> markerBlocks(marker, now) turning false after FRAME_FAILURE_RETRY_MS
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/video-frames.qnt
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=safety --max-samples 100000 --max-steps 40            # holds
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --step=takeoverStep --invariant=safety --max-samples 10000 --max-steps 20 # holds (guided: dying makes and takeovers)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugOwnedByRow --invariant=strayFramesUnowned --max-samples 100000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugGenerateAnyState --invariant=framesOnlyFromAttached --max-samples 100000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoNegativeCache --invariant=boundedAttempts --max-samples 100000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoClaim --invariant=oneMakeAtATime --max-samples 100000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoAttemptCap --invariant=boundedAttempts --max-samples 100000 --max-steps 40 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoAttemptCap --step=takeoverStep --invariant=boundedAttempts --max-samples 10000 --max-steps 20 # violated (bug instance, guided)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --step=unsavedStep --invariant=safety --max-samples 10000 --max-steps 20 # holds (guided: saves that fail)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugFailedSaveReleases --step=unsavedStep --invariant=boundedAttempts --max-samples 10000 --max-steps 20 # violated (bug instance, guided)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverStray --max-samples 10000                        # violated by design (witness: the race happens)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverFailed --max-samples 10000                       # violated by design (witness: a make can fail)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverClaimLost --max-samples 10000                    # violated by design (witness: a racing fetch loses the claim)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverTakenOver --max-samples 10000                    # violated by design (witness: a dead make's claim is taken over)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverGaveUp --max-samples 100000 --max-steps 40       # violated by design (witness: the attempt cap writes a marker)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --step=takeoverStep --invariant=neverGaveUp --max-samples 10000 --max-steps 20 # violated by design (witness, guided)
 */
module videoFrames {
  /** false models owned() that keeps a frames/ key while its row exists, whatever the object state (rows are never deleted). */
  const OWNED_NEEDS_LIVE_OBJECT: bool
  /** false models a fetch that starts a make without checking the attachment is attached. */
  const GENERATE_CHECKS_ATTACHED: bool
  /** false models a fetch that ignores the failure marker and asks Media again. */
  const NEGATIVE_CACHE: bool
  /** false models a fetch that starts a make without the conditional claim (racing fetches each make one). */
  const CLAIM: bool
  /** false models takeovers that never give up (a make that keeps dying is retried forever). */
  const ATTEMPT_CAP: bool
  /** false models a claim that is released although nothing was saved. */
  const FAILED_SAVE_KEEPS_CLAIM: bool

  /** FRAME_MAX_ATTEMPTS. */
  pure val MAX_ATTEMPTS = 3

  type Row = Attached | DeletedRequested | DeletedDone

  var row: Row
  /** Makes running (several only without the claim). */
  var inflight: int
  /** R2 holds the sheet. */
  var sheet: bool
  /** R2 holds a failure marker that blocks (not expired). */
  var marker: bool
  /** That marker is the permanent kind (oversize). */
  var permanent: bool
  /** R2 holds the in-flight claim. */
  var claim: bool
  /** The attempt carried in the claim (0 when no claim was taken since the last release or marker expiry). */
  var attempts: int
  /** Ghost: makes started since a marker last expired (Media calls in this window). */
  var started: int
  /** Ghost: something was saved after the purge deleted the object (the race). */
  var stray: bool
  /** Ghost: every make in flight started from an attached row. */
  var fromAttached: bool
  /** Ghost witnesses. */
  var claimLost: bool
  var tookOver: bool
  var gaveUp: bool

  pure def objectLive(r: Row): bool = r == Attached
  pure def ownedFrames(r: Row): bool = if (OWNED_NEEDS_LIVE_OBJECT) r != DeletedDone else true
  def capReached: bool = ATTEMPT_CAP and attempts >= MAX_ATTEMPTS
  def mayClaim: bool = all {
    not(sheet),
    NEGATIVE_CACHE implies not(marker),
    GENERATE_CHECKS_ATTACHED implies objectLive(row),
    CLAIM implies not(claim),
  }

  action unchangedGhosts = all { stray' = stray, fromAttached' = fromAttached, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp }

  action init = all {
    row' = Attached, inflight' = 0, sheet' = false, marker' = false, permanent' = false, claim' = false, attempts' = 0, started' = 0,
    stray' = false, fromAttached' = true, claimLost' = false, tookOver' = false, gaveUp' = false,
  }

  /** A fetch wins the claim under the cap: it starts a make (attempt + 1). */
  action request = all {
    mayClaim,
    not(capReached),
    inflight' = inflight + 1,
    claim' = true,
    attempts' = attempts + 1,
    started' = started + 1,
    fromAttached' = (fromAttached and objectLive(row)),
    tookOver' = (tookOver or attempts > 0),
    row' = row, sheet' = sheet, marker' = marker, permanent' = permanent, stray' = stray, claimLost' = claimLost, gaveUp' = gaveUp,
  }

  /** A fetch wins the claim at the cap: it writes a 'died' marker (expiring) and releases the claim instead of a make. */
  action giveUp = all {
    mayClaim,
    capReached,
    marker' = true,
    permanent' = false,
    claim' = false,
    gaveUp' = true,
    stray' = (stray or row == DeletedDone),
    row' = row, inflight' = inflight, sheet' = sheet, attempts' = attempts, started' = started, fromAttached' = fromAttached, claimLost' = claimLost, tookOver' = tookOver,
  }

  /** A racing fetch finds the claim taken: it answers pending and starts nothing. */
  action loseClaim = all {
    CLAIM,
    claim,
    not(sheet),
    claimLost' = true,
    row' = row, inflight' = inflight, sheet' = sheet, marker' = marker, permanent' = permanent, claim' = claim, attempts' = attempts, started' = started,
    stray' = stray, fromAttached' = fromAttached, tookOver' = tookOver, gaveUp' = gaveUp,
  }

  /** A make saves the sheet or a marker (oversize: permanent; Media failed: expiring), then releases the claim. */
  action save = all {
    inflight > 0,
    nondet ok = Set(true, false).oneOf()
    nondet oversize = Set(true, false).oneOf()
    all {
      inflight' = inflight - 1,
      sheet' = (sheet or ok),
      marker' = (marker or not(ok)),
      permanent' = if (ok) permanent else oversize,
      claim' = false,
      attempts' = 0,
      stray' = (stray or row == DeletedDone),
      fromAttached' = if (inflight == 1) true else fromAttached,
      row' = row, started' = started, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp,
    },
  }

  /** Media answered, but R2 did not take the sheet or the marker: the claim and its count stay. */
  action saveFails = all {
    inflight > 0,
    inflight' = inflight - 1,
    claim' = (claim and FAILED_SAVE_KEEPS_CLAIM),
    attempts' = if (FAILED_SAVE_KEEPS_CLAIM) attempts else 0,
    fromAttached' = if (inflight == 1) true else fromAttached,
    row' = row, sheet' = sheet, marker' = marker, permanent' = permanent, started' = started,
    stray' = stray, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp,
  }

  /** The 'died' marker cannot be saved: the fetch that won the claim at the cap keeps it, and the next one tries again. */
  action giveUpFails = all {
    mayClaim,
    capReached,
    claim' = FAILED_SAVE_KEEPS_CLAIM,
    attempts' = if (FAILED_SAVE_KEEPS_CLAIM) attempts else 0,
    row' = row, inflight' = inflight, sheet' = sheet, marker' = marker, permanent' = permanent, started' = started, unchangedGhosts,
  }

  /**
   * A make finds the video gone or R2 failing before Media: Media was not asked. The claim is kept (its TTL frees
   * it), so the attempt count survives: releasing it here would forget the dead makes before it.
   */
  action abandon = all {
    inflight > 0,
    started > 0,
    inflight' = inflight - 1,
    started' = started - 1,
    fromAttached' = if (inflight == 1) true else fromAttached,
    row' = row, sheet' = sheet, marker' = marker, permanent' = permanent, claim' = claim, attempts' = attempts,
    stray' = stray, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp,
  }

  /** A make dies (the waitUntil limit, the isolate stops): its claim stays behind. */
  action die = all {
    inflight > 0,
    inflight' = inflight - 1,
    fromAttached' = if (inflight == 1) true else fromAttached,
    row' = row, sheet' = sheet, marker' = marker, permanent' = permanent, claim' = claim, attempts' = attempts, started' = started,
    stray' = stray, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp,
  }

  /** A claim older than its TTL (its make died) can be taken over: the next request counts one more attempt. */
  action expire = all {
    claim,
    inflight == 0,
    claim' = false,
    row' = row, inflight' = inflight, sheet' = sheet, marker' = marker, permanent' = permanent, attempts' = attempts, started' = started, unchangedGhosts,
  }

  /** An expiring marker gets older than FRAME_FAILURE_RETRY_MS: the video may be tried again from scratch. */
  action markerExpire = all {
    marker,
    not(permanent),
    not(claim),
    inflight == 0,
    marker' = false,
    attempts' = 0,
    started' = 0,
    row' = row, inflight' = inflight, sheet' = sheet, permanent' = permanent, claim' = claim, unchangedGhosts,
  }

  /** Moderation deletes the attachment: the row moves, the object mark is requested. */
  action delete = all {
    row == Attached,
    row' = DeletedRequested,
    inflight' = inflight, sheet' = sheet, marker' = marker, permanent' = permanent, claim' = claim, attempts' = attempts, started' = started, unchangedGhosts,
  }

  /** The purge fx: delete the object and every frames/ key, then save objectDeleted. May fail (stays requested). */
  action purge = all {
    row == DeletedRequested,
    nondet succeeds = Set(true, false).oneOf()
    all {
      sheet' = false,
      marker' = false,
      claim' = false,
      row' = if (succeeds) DeletedDone else row,
      stray' = false,
      inflight' = inflight, permanent' = permanent, attempts' = attempts, started' = started,
      fromAttached' = fromAttached, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp,
    },
  }

  /** The file sweep: unowned frames/ keys go (the grace is a matter of time, abstracted here). */
  action sweep = all {
    sheet or marker or claim,
    not(ownedFrames(row)),
    sheet' = false,
    marker' = false,
    claim' = false,
    stray' = false,
    row' = row, inflight' = inflight, permanent' = permanent, attempts' = attempts, started' = started,
    fromAttached' = fromAttached, claimLost' = claimLost, tookOver' = tookOver, gaveUp' = gaveUp,
  }

  action step = any { request, giveUp, giveUpFails, loseClaim, save, saveFails, abandon, die, expire, markerExpire, delete, purge, sweep }
  /**
   * A guided search over dying makes and takeovers, added to (never replacing) the runs over step: reaching the cap
   * takes request, die and expire MAX_ATTEMPTS times in a row. A subset of step (the gate checks it), so its traces
   * are traces of the model; it deadlocks after giveUp.
   */
  action takeoverStep = any { request, giveUp, die, expire }

  /** Guided: makes whose saves fail, and the takeovers of their claims. A subset of step. */
  action unsavedStep = any { request, giveUpFails, saveFails, expire }

  /** Something saved after the purge is not owned, so the sweep will take it. */
  val strayFramesUnowned = stray implies not(ownedFrames(row))
  /** Every make in flight started from an attached row. */
  val framesOnlyFromAttached = inflight > 0 implies fromAttached
  /** Frames never stay owned for an attachment whose object is gone. */
  val noOwnedFramesAfterPurge = ((sheet or marker or claim) and row == DeletedDone) implies not(ownedFrames(row))
  /** Racing fetches never send a video to Media twice at once. */
  val oneMakeAtATime = inflight <= 1
  /** Between marker expiries a video is sent to Media at most MAX_ATTEMPTS times, dying makes included. */
  val boundedAttempts = started <= MAX_ATTEMPTS
  val safety = strayFramesUnowned and noOwnedFramesAfterPurge and framesOnlyFromAttached and oneMakeAtATime and boundedAttempts

  /** Witnesses. */
  val neverStray = not(stray)
  val neverFailed = not(marker)
  val neverClaimLost = not(claimLost)
  val neverTakenOver = not(tookOver)
  val neverGaveUp = not(gaveUp)
}

module correct { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = true, ATTEMPT_CAP = true, FAILED_SAVE_KEEPS_CLAIM = true).* }
module bugOwnedByRow { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = false, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = true, ATTEMPT_CAP = true, FAILED_SAVE_KEEPS_CLAIM = true).* }
module bugGenerateAnyState { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = false, NEGATIVE_CACHE = true, CLAIM = true, ATTEMPT_CAP = true, FAILED_SAVE_KEEPS_CLAIM = true).* }
module bugNoNegativeCache { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = false, CLAIM = true, ATTEMPT_CAP = true, FAILED_SAVE_KEEPS_CLAIM = true).* }
module bugNoClaim { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = false, ATTEMPT_CAP = true, FAILED_SAVE_KEEPS_CLAIM = true).* }
module bugNoAttemptCap { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = true, ATTEMPT_CAP = false, FAILED_SAVE_KEEPS_CLAIM = true).* }
module bugFailedSaveReleases { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = true, ATTEMPT_CAP = true, FAILED_SAVE_KEEPS_CLAIM = false).* }
