// -*- mode: Bluespec; -*-
/**
 * Video frames of an attachment (issue #6; apps/web/src/server/services/attachment/delivery.ts, frame-key.ts,
 * repositories/files.ts owned(), services/moderation/purge.ts).
 *
 * fetch_attachment makes a frame sheet lazily: it reads the attachment row (only an attached one), then — later —
 * writes files/<id>/frames/0.jpg. Moderation can delete the attachment in between. The purge (attachment-lifecycle
 * deleteObject fx) deletes the object and the sheet, then saves objectDeleted; a failure in between leaves the mark
 * requested and the Cron reruns it. The file sweep deletes an unowned object past the grace. A sheet is owned only
 * while its row's object is not deleted, so a sheet written after the purge (the race) becomes sweepable.
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/video-frames.qnt
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30           # holds
 *   mise exec -- quint run specs/video-frames.qnt --main=bugOwnedByRow --invariant=strayFramesUnowned --max-samples 10000        # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=bugGenerateAnyState --invariant=framesOnlyFromAttached --max-samples 10000 # violated (bug instance)
 *   mise exec -- quint run specs/video-frames.qnt --main=correct --invariant=neverStray --max-samples 10000                      # violated by design (witness: the race happens)
 */
module videoFrames {
  /** false models owned() that keeps a frame while its row exists, whatever the object state (rows are never deleted). */
  const OWNED_NEEDS_LIVE_OBJECT: bool
  /** false models a generate that does not check the attachment is attached. */
  const GENERATE_CHECKS_ATTACHED: bool

  type Row = Attached | DeletedRequested | DeletedDone

  var row: Row
  /** A generate read the row as attached and has not written its sheet yet. */
  var generating: bool
  /** Ghost: R2 holds the frame sheet. */
  var frames: bool
  /** Ghost: the sheet was written after the purge deleted the object (the race). */
  var stray: bool
  /** Ghost: the generate in flight read an attached row. */
  var fromAttached: bool

  pure def objectLive(r: Row): bool = r == Attached
  pure def ownedFrames(r: Row): bool = if (OWNED_NEEDS_LIVE_OBJECT) r != DeletedDone else true

  action init = all { row' = Attached, generating' = false, frames' = false, stray' = false, fromAttached' = true }

  /** fetch_attachment reads the row; only an attached attachment gets frames. */
  action startGenerate = all {
    not(generating),
    not(frames),
    GENERATE_CHECKS_ATTACHED implies objectLive(row),
    generating' = true,
    fromAttached' = objectLive(row),
    row' = row, frames' = frames, stray' = stray,
  }

  /** The sheet lands in R2 (MEDIA returned and the put succeeded), whatever happened to the row meanwhile. */
  action finishGenerate = all {
    generating,
    generating' = false,
    frames' = true,
    stray' = row == DeletedDone,
    row' = row, fromAttached' = fromAttached,
  }

  /** A generate fails (MEDIA or the put): nothing is written. */
  action failGenerate = all { generating, generating' = false, row' = row, frames' = frames, stray' = stray, fromAttached' = fromAttached }

  /** Moderation deletes the attachment: the row moves, the object mark is requested. */
  action delete = all { row == Attached, row' = DeletedRequested, generating' = generating, frames' = frames, stray' = stray, fromAttached' = fromAttached }

  /** The purge fx: delete the object and the sheet, then save objectDeleted. May fail (stays requested). */
  action purge = all {
    row == DeletedRequested,
    nondet succeeds = Set(true, false).oneOf()
    all {
      frames' = false,
      row' = if (succeeds) DeletedDone else row,
      generating' = generating,
      stray' = false,
      fromAttached' = fromAttached,
    },
  }

  /** The file sweep: an unowned sheet goes (the grace is a matter of time, abstracted here). */
  action sweep = all {
    frames,
    not(ownedFrames(row)),
    frames' = false,
    stray' = false,
    row' = row, generating' = generating, fromAttached' = fromAttached,
  }

  action step = any { startGenerate, finishGenerate, failGenerate, delete, purge, sweep }

  /** A sheet written after the purge is not owned, so the sweep will take it. */
  val strayFramesUnowned = stray implies not(ownedFrames(row))
  /** A generate in flight started from an attached row. */
  val framesOnlyFromAttached = generating implies fromAttached
  /** Frames never exist for an attachment whose object is gone, except a stray sheet the sweep can take. */
  val noOwnedFramesAfterPurge = (frames and row == DeletedDone) implies not(ownedFrames(row))
  val safety = strayFramesUnowned and noOwnedFramesAfterPurge and framesOnlyFromAttached

  /** Witness: the race does happen. */
  val neverStray = not(stray)
}

module correct { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = true).* }
module bugOwnedByRow { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = false, GENERATE_CHECKS_ATTACHED = true).* }
module bugGenerateAnyState { import videoFrames(OWNED_NEEDS_LIVE_OBJECT = true, GENERATE_CHECKS_ATTACHED = false).* }
