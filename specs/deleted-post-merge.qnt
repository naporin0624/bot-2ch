// -*- mode: Bluespec; -*-
/**
 * Thread view: a deletion heard while a read that holds the post is under way (#281).
 *
 * One post P, visible on the server until a moderator deletes it (never undone). A read of posts (Latest, a gap, a
 * jump, or the stream's pull) takes its snapshot of P when the server answers it, and may reach the page later. The
 * `deleted` signal makes the page read P on its own; that answer goes to P's preview entry and replaces P in the list
 * where P is loaded. Later pulls ask only for posts after the last one, so nothing reads P again. Opening the preview
 * of P reads it into the same entry, and that answer may be older than the deletion too.
 *
 * Mirrors apps/web/src/features/thread/cache.ts:
 *   heard / known   <-> useThreadStream's reread, and the entry postQueryKey(threadID, no) it writes
 *   answerLands     <-> insertPage / appendPosts of withKnownDeletions(page, known)
 *   rereadLands     <-> replacePost, cancelQueries of the preview's own read, and the preview entry
 *   previewLands    <-> the query of the `>>N` preview (reply-anchor)
 * Left out: a failed re-read (retried by the driver, specs/stream-lifecycle.qnt).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/deleted-post-merge.qnt
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=correct --invariant=deletionShown --max-samples 10000 --max-steps 20           # holds
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=bugMergeAsRead --invariant=deletionShown --max-samples 10000 --max-steps 20    # violated (bug instance)
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=bugPreviewOutlives --invariant=deletionShown --max-samples 10000 --max-steps 20  # violated (bug instance)
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=correct --invariant=neverCorrected --max-samples 10000 --max-steps 20          # violated by design (witness)
 */
module deletedPostMerge {
  /** false models a page that adds an answer as it came, whatever it already knows of its posts. */
  const PREFER_KNOWN_DELETION: bool
  /** false models a re-read that lets a preview read already under way write over its answer. */
  const CANCEL_PREVIEW: bool

  type Shown = NotLoaded | Visible | Deleted
  type Read = NoRead | Asked | AnsweredVisible | AnsweredDeleted

  var server: Shown
  var list: Shown
  /** The preview entry of P holds its deletion. */
  var known: bool
  var read: Read
  /** The read that opening the preview sent. */
  var preview: Read
  /** The signal is on its way; the single read it asks for is under way. */
  var signal: bool
  var reread: bool
  /** Ghost: the page has handled the deletion. */
  var handled: bool
  /** Ghost (witness): an answer older than the deletion landed after it was known. */
  var corrected: bool

  action init = all { server' = Visible, list' = NotLoaded, known' = false, read' = NoRead, signal' = false, reread' = false, corrected' = false, preview' = NoRead, handled' = false }

  action delete = all {
    server == Visible,
    server' = Deleted, signal' = true,
    list' = list, known' = known, read' = read, reread' = reread, corrected' = corrected, preview' = preview, handled' = handled,
  }
  action ask = all {
    read == NoRead, list == NotLoaded,
    read' = Asked,
    server' = server, list' = list, known' = known, signal' = signal, reread' = reread, corrected' = corrected, preview' = preview, handled' = handled,
  }
  action answer = all {
    read == Asked,
    read' = if (server == Deleted) AnsweredDeleted else AnsweredVisible,
    server' = server, list' = list, known' = known, signal' = signal, reread' = reread, corrected' = corrected, preview' = preview, handled' = handled,
  }
  action answerLands = all {
    read == AnsweredVisible or read == AnsweredDeleted,
    list' = if (read == AnsweredDeleted or (known and PREFER_KNOWN_DELETION)) Deleted else Visible,
    corrected' = (corrected or (known and read == AnsweredVisible)),
    read' = NoRead,
    server' = server, known' = known, signal' = signal, reread' = reread, preview' = preview, handled' = handled,
  }
  action hear = all {
    signal,
    signal' = false, reread' = true,
    server' = server, list' = list, known' = known, read' = read, corrected' = corrected, preview' = preview, handled' = handled,
  }
  /** The signal follows the deletion, so the single read always answers with it. */
  action rereadLands = all {
    reread,
    reread' = false, known' = true,
    list' = if (list == NotLoaded) NotLoaded else Deleted,
    preview' = if (CANCEL_PREVIEW) NoRead else preview, handled' = true,
    server' = server, read' = read, signal' = signal, corrected' = corrected,
  }

  action openPreview = all {
    preview == NoRead,
    preview' = Asked,
    server' = server, list' = list, known' = known, read' = read, signal' = signal, reread' = reread, corrected' = corrected, handled' = handled,
  }
  action previewAnswer = all {
    preview == Asked,
    preview' = if (server == Deleted) AnsweredDeleted else AnsweredVisible,
    server' = server, list' = list, known' = known, read' = read, signal' = signal, reread' = reread, corrected' = corrected, handled' = handled,
  }
  action previewLands = all {
    preview == AnsweredVisible or preview == AnsweredDeleted,
    known' = (preview == AnsweredDeleted),
    preview' = NoRead,
    server' = server, list' = list, read' = read, signal' = signal, reread' = reread, corrected' = corrected, handled' = handled,
  }

  action step = any { delete, ask, answer, answerLands, hear, rereadLands, openPreview, previewAnswer, previewLands }

  /** Once the page has handled the deletion, neither the list nor the preview shows the deleted words. */
  val deletionShown = handled implies (list != Visible and known)

  val neverCorrected = not(corrected)
}

module correct {
  import deletedPostMerge(PREFER_KNOWN_DELETION = true, CANCEL_PREVIEW = true).*
}

module bugMergeAsRead {
  import deletedPostMerge(PREFER_KNOWN_DELETION = false, CANCEL_PREVIEW = true).*
}

module bugPreviewOutlives {
  import deletedPostMerge(PREFER_KNOWN_DELETION = true, CANCEL_PREVIEW = false).*
}
