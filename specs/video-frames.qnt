// -*- mode: Bluespec; -*-
/**
 * Video frame sheets of an attachment (issue #6; packages/domain/src/frame-sheet.ts, apps/web/src/server/services/
 * attachment/delivery.ts, repositories/files.ts owned(), services/moderation/purge.ts).
 *
 * fetch_attachment reads R2: a stored sheet (files/<id>/frames/0.jpg) is shown, a failure marker
 * (files/<id>/frames/none) means no frames, and nothing at all starts a make in ctx.waitUntil for an attached row
 * (FrameSheet absent → making). The make finishes later — possibly after a moderation delete — and saves either the
 * sheet (stored) or the marker (failed: Media refused it or the sheet is over the inline cap), so a video is sent to
 * Media at most once. The purge (attachment-lifecycle deleteObject fx) deletes the object, the sheet and the marker,
 * then saves objectDeleted; a failure leaves the mark requested and the Cron reruns it. The file sweep deletes an
 * unowned object past the grace; a frames/ key is owned only while its row's object is not deleted, so a sheet or a
 * marker written after the purge (the race) becomes sweepable.
 *
 * One make at a time is modelled; two first fetches racing can both start one (bounded by the callers, not modelled).
 *
 * Mirrors frame-sheet.ts:
 *   Sheet variants (Absent / Making / Stored / Failed)  <-> FrameSheet (absent / making / stored / failed)
 *   request / made / mediaFailed / saved                <-> transition() cases requested / made / mediaFailed / saved
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/video-frames.qnt
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30             # holds
 *   mise exec -- quint run specs/video-frames.qnt --main=bugOwnedByRow --invariant=strayFramesUnowned --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugGenerateAnyState --invariant=framesOnlyFromAttached --max-samples 10000 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugNoNegativeCache --invariant=atMostOneMake --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverStray --max-samples 10000                        # violated by design (witness: the race happens)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverFailed --max-samples 10000                       # violated by design (witness: a make can fail)
 */
module videoFrames {
  /** false models owned() that keeps a frames/ key while its row exists, whatever the object state (rows are never deleted). */
  const OWNED_NEEDS_LIVE_OBJECT: bool
  /** false models a fetch that starts a make without checking the attachment is attached. */
  const GENERATE_CHECKS_ATTACHED: bool
  /** false models a fetch that ignores the failure marker and asks Media again. */
  const NEGATIVE_CACHE: bool

  type Row = Attached | DeletedRequested | DeletedDone

  var row: Row
  /** A make read the row as attached and has not saved its outcome yet. */
  var making: bool
  /** R2 holds the sheet. */
  var sheet: bool
  /** R2 holds the failure marker. */
  var marker: bool
  /** Ghost: a sheet or marker was saved after the purge deleted the object (the race). */
  var stray: bool
  /** Ghost: the make in flight read an attached row. */
  var fromAttached: bool
  /** Ghost: how many times Media was asked (a save follows every Media call). */
  var makes: int

  pure def objectLive(r: Row): bool = r == Attached
  pure def ownedFrames(r: Row): bool = if (OWNED_NEEDS_LIVE_OBJECT) r != DeletedDone else true

  action init = all { row' = Attached, making' = false, sheet' = false, marker' = false, stray' = false, fromAttached' = true, makes' = 0 }

  /** fetch_attachment finds neither a sheet nor (with the negative cache) a marker, and starts a make. */
  action request = all {
    not(making),
    not(sheet),
    NEGATIVE_CACHE implies not(marker),
    GENERATE_CHECKS_ATTACHED implies objectLive(row),
    making' = true,
    fromAttached' = objectLive(row),
    row' = row, sheet' = sheet, marker' = marker, stray' = stray, makes' = makes,
  }

  /** The make saves its outcome: the sheet (made) or the marker (Media failed, or the sheet is over the cap). */
  action save = all {
    making,
    nondet ok = Set(true, false).oneOf()
    all {
      making' = false,
      sheet' = (sheet or ok),
      marker' = (marker or not(ok)),
      stray' = (stray or row == DeletedDone),
      makes' = makes + 1,
      row' = row, fromAttached' = fromAttached,
    },
  }

  /** The make finds the video gone or R2 failing before Media is asked: nothing is saved (the next fetch tries again). */
  action abandon = all { making, making' = false, row' = row, sheet' = sheet, marker' = marker, stray' = stray, fromAttached' = fromAttached, makes' = makes }

  /** Moderation deletes the attachment: the row moves, the object mark is requested. */
  action delete = all { row == Attached, row' = DeletedRequested, making' = making, sheet' = sheet, marker' = marker, stray' = stray, fromAttached' = fromAttached, makes' = makes }

  /** The purge fx: delete the object, the sheet and the marker, then save objectDeleted. May fail (stays requested). */
  action purge = all {
    row == DeletedRequested,
    nondet succeeds = Set(true, false).oneOf()
    all {
      sheet' = false,
      marker' = false,
      row' = if (succeeds) DeletedDone else row,
      stray' = false,
      making' = making, fromAttached' = fromAttached, makes' = makes,
    },
  }

  /** The file sweep: unowned frames/ keys go (the grace is a matter of time, abstracted here). */
  action sweep = all {
    sheet or marker,
    not(ownedFrames(row)),
    sheet' = false,
    marker' = false,
    stray' = false,
    row' = row, making' = making, fromAttached' = fromAttached, makes' = makes,
  }

  action step = any { request, save, abandon, delete, purge, sweep }

  /** A sheet or marker saved after the purge is not owned, so the sweep will take it. */
  val strayFramesUnowned = stray implies not(ownedFrames(row))
  /** A make in flight started from an attached row. */
  val framesOnlyFromAttached = making implies fromAttached
  /** Frames never stay owned for an attachment whose object is gone. */
  val noOwnedFramesAfterPurge = ((sheet or marker) and row == DeletedDone) implies not(ownedFrames(row))
  /** A video is sent to Media at most once while it is attached (one make at a time). */
  val atMostOneMake = makes <= 1
  val safety = strayFramesUnowned and noOwnedFramesAfterPurge and framesOnlyFromAttached and atMostOneMake

  /** Witnesses: the race does happen; a make can fail. */
  val neverStray = not(stray)
  val neverFailed = not(marker)
}

module correct { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true).* }
module bugOwnedByRow { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = false, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = true).* }
module bugGenerateAnyState { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = false, NEGATIVE_CACHE = true).* }
module bugNoNegativeCache { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true, NEGATIVE_CACHE = false).* }
