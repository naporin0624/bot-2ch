// -*- mode: Bluespec; -*-
/**
 * Video frame sheets of an attachment (issue #6; packages/domain/src/frame-sheet.ts, apps/web/src/server/services/
 * attachment/delivery.ts, repositories/files.ts claim() / owned(), services/moderation/purge.ts).
 *
 * fetch_attachment reads R2: a stored sheet (files/<id>/frames/0.jpg) is shown, a failure marker
 * (files/<id>/frames/none) means no frames, and otherwise the fetch tries to claim the in-flight marker
 * (files/<id>/frames/making, an R2 put with onlyIf etagDoesNotMatch '*'). Only the fetch that wins the claim starts a
 * make in ctx.waitUntil (FrameSheet absent → making{self}); the others see making{other} and answer pending. The make
 * finishes later — possibly after a moderation delete — saves the sheet (stored) or the failure marker (failed: Media
 * refused it or the sheet is over the cap), and releases the claim; a make that finds the video gone or R2 failing
 * before Media releases it without saving. A claim whose make died is taken over after its TTL (expire), which is
 * longer than any make. So a video is sent to Media at most once, however many fetches race.
 *
 * The purge (attachment-lifecycle deleteObject fx) deletes the object and every frames/ key, then saves
 * objectDeleted; a failure leaves the mark requested and the Cron reruns it. The file sweep deletes an unowned object
 * past the grace; a frames/ key is owned only while its row's object is not deleted, so anything a make writes after
 * the purge (the race) becomes sweepable.
 *
 * Mirrors frame-sheet.ts:
 *   claim won / lost                      <-> transition(absent, claimed | claimLost) → making{self | other}
 *   save / abandon                        <-> transition(making{self}, made | mediaFailed | abandoned), fx release
 *   Sheet / Marker / Claim objects        <-> fromStored({ sheet, marker, making })
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/video-frames.qnt
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30             # holds
 *   mise exec -- quint run specs/video-frames.qnt --main=bugOwnedByRow --invariant=strayFramesUnowned --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugGenerateAnyState --invariant=framesOnlyFromAttached --max-samples 10000 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoNegativeCache --invariant=atMostOneMake --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoClaim --invariant=atMostOneMake --max-samples 10000                  # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverStray --max-samples 10000                        # violated by design (witness: the race happens)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverFailed --max-samples 10000                       # violated by design (witness: a make can fail)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverClaimLost --max-samples 10000                    # violated by design (witness: a racing fetch loses the claim)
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

  type Row = Attached | DeletedRequested | DeletedDone

  var row: Row
  /** Makes started and not finished (several only without the claim). */
  var inflight: int
  /** R2 holds the sheet. */
  var sheet: bool
  /** R2 holds the failure marker. */
  var marker: bool
  /** R2 holds the in-flight claim. */
  var claim: bool
  /** Ghost: something was saved after the purge deleted the object (the race). */
  var stray: bool
  /** Ghost: every make in flight started from an attached row. */
  var fromAttached: bool
  /** Ghost: how many times Media was asked (a save follows every Media call). */
  var makes: int
  /** Ghost: a racing fetch found the claim taken. */
  var claimLost: bool

  pure def objectLive(r: Row): bool = r == Attached
  pure def ownedFrames(r: Row): bool = if (OWNED_NEEDS_LIVE_OBJECT) r != DeletedDone else true

  action init = all {
    row' = Attached, inflight' = 0, sheet' = false, marker' = false, claim' = false,
    stray' = false, fromAttached' = true, makes' = 0, claimLost' = false,
  }

  /** A fetch finds no sheet (nor, with the negative cache, a marker) and wins the claim: it starts a make. */
  action request = all {
    not(sheet),
    NEGATIVE_CACHE implies not(marker),
    GENERATE_CHECKS_ATTACHED implies objectLive(row),
    CLAIM implies not(claim),
    inflight' = inflight + 1,
    claim' = true,
    fromAttached' = (fromAttached and objectLive(row)),
    row' = row, sheet' = sheet, marker' = marker, stray' = stray, makes' = makes, claimLost' = claimLost,
  }

  /** A racing fetch finds the claim taken: it answers pending and starts nothing. */
  action loseClaim = all {
    CLAIM,
    claim,
    not(sheet),
    claimLost' = true,
    row' = row, inflight' = inflight, sheet' = sheet, marker' = marker, claim' = claim, stray' = stray, fromAttached' = fromAttached, makes' = makes,
  }

  /** A make asks Media, saves the sheet or the marker, then releases the claim. */
  action save = all {
    inflight > 0,
    nondet ok = Set(true, false).oneOf()
    all {
      inflight' = inflight - 1,
      sheet' = (sheet or ok),
      marker' = (marker or not(ok)),
      claim' = false,
      stray' = (stray or row == DeletedDone),
      makes' = makes + 1,
      fromAttached' = if (inflight == 1) true else fromAttached,
      row' = row, claimLost' = claimLost,
    },
  }

  /** A make finds the video gone or R2 failing before Media is asked: it releases the claim, nothing else. */
  action abandon = all {
    inflight > 0,
    inflight' = inflight - 1,
    claim' = false,
    fromAttached' = if (inflight == 1) true else fromAttached,
    row' = row, sheet' = sheet, marker' = marker, stray' = stray, makes' = makes, claimLost' = claimLost,
  }

  /** A claim whose make died (the isolate stopped) is taken over after its TTL, which outlasts any live make. */
  action expire = all {
    claim,
    inflight == 0,
    claim' = false,
    row' = row, inflight' = inflight, sheet' = sheet, marker' = marker, stray' = stray, fromAttached' = fromAttached, makes' = makes, claimLost' = claimLost,
  }

  /** Moderation deletes the attachment: the row moves, the object mark is requested. */
  action delete = all {
    row == Attached,
    row' = DeletedRequested,
    inflight' = inflight, sheet' = sheet, marker' = marker, claim' = claim, stray' = stray, fromAttached' = fromAttached, makes' = makes, claimLost' = claimLost,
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
      inflight' = inflight, fromAttached' = fromAttached, makes' = makes, claimLost' = claimLost,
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
    row' = row, inflight' = inflight, fromAttached' = fromAttached, makes' = makes, claimLost' = claimLost,
  }

  action step = any { request, loseClaim, save, abandon, expire, delete, purge, sweep }

  /** Something saved after the purge is not owned, so the sweep will take it. */
  val strayFramesUnowned = stray implies not(ownedFrames(row))
  /** Every make in flight started from an attached row. */
  val framesOnlyFromAttached = inflight > 0 implies fromAttached
  /** Frames never stay owned for an attachment whose object is gone. */
  val noOwnedFramesAfterPurge = ((sheet or marker or claim) and row == DeletedDone) implies not(ownedFrames(row))
  /** A video is sent to Media at most once, however many fetches race. */
  val atMostOneMake = makes + inflight <= 1
  val safety = strayFramesUnowned and noOwnedFramesAfterPurge and framesOnlyFromAttached and atMostOneMake

  /** Witnesses: the race does happen; a make can fail; a racing fetch can lose the claim. */
  val neverStray = not(stray)
  val neverFailed = not(marker)
  val neverClaimLost = not(claimLost)
}

module correct { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = true).* }
module bugOwnedByRow { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = false, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = true).* }
module bugGenerateAnyState { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = false, NEGATIVE_CACHE = true, CLAIM = true).* }
module bugNoNegativeCache { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = false, CLAIM = true).* }
module bugNoClaim { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true, CLAIM = false).* }
