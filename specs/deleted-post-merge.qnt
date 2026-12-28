// -*- mode: Bluespec; -*-
/**
 * Thread view: a deletion heard while a read that holds the post is under way (#281).
 *
 * One post P, visible on the server until a moderator deletes it (never undone). A read of posts (Latest, a gap, a
 * jump, or the stream's pull) takes its snapshot of P when the server answers it, and may reach the page later. The
 * `deleted` signal makes the page read P on its own; that answer goes to P's preview entry and replaces P in the list
 * where P is loaded. Later pulls ask only for posts after the last one, so nothing reads P again.
 *
 * Mirrors apps/web/src/features/thread/cache.ts:
 *   heard / known   <-> useThreadStream's reread, and the entry postQueryKey(threadID, no) it writes
 *   answerLands     <-> insertPage / appendPosts of withKnownDeletions(page, known)
 *   rereadLands     <-> replacePost and the preview entry
 * Left out: a failed re-read (retried by the driver, specs/stream-lifecycle.qnt).
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/deleted-post-merge.qnt
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=correct --invariant=deletionShown --max-samples 10000 --max-steps 20           # holds
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=bugMergeAsRead --invariant=deletionShown --max-samples 10000 --max-steps 20    # violated (bug instance)
 *   mise exec -- quint run specs/deleted-post-merge.qnt --main=correct --invariant=neverCorrected --max-samples 10000 --max-steps 20          # violated by design (witness)
 */
module deletedPostMerge {
  /** false models a page that adds an answer as it came, whatever it already knows of its posts. */
  const PREFER_KNOWN_DELETION: bool

  type Shown = NotLoaded | Visible | Deleted
  type Read = NoRead | Asked | AnsweredVisible | AnsweredDeleted

  var server: Shown
  var list: Shown
  /** The preview entry of P holds its deletion. */
  var known: bool
  var read: Read
  /** The signal is on its way; the single read it asks for is under way. */
  var signal: bool
  var reread: bool
  /** Ghost (witness): an answer older than the deletion landed after it was known. */
  var corrected: bool

  action init = all { server' = Visible, list' = NotLoaded, known' = false, read' = NoRead, signal' = false, reread' = false, corrected' = false }

  action delete = all {
    server == Visible,
    server' = Deleted, signal' = true,
    list' = list, known' = known, read' = read, reread' = reread, corrected' = corrected,
  }
  action ask = all {
    read == NoRead, list == NotLoaded,
    read' = Asked,
    server' = server, list' = list, known' = known, signal' = signal, reread' = reread, corrected' = corrected,
  }
  action answer = all {
    read == Asked,
    read' = if (server == Deleted) AnsweredDeleted else AnsweredVisible,
    server' = server, list' = list, known' = known, signal' = signal, reread' = reread, corrected' = corrected,
  }
  action answerLands = all {
    read == AnsweredVisible or read == AnsweredDeleted,
    list' = if (read == AnsweredDeleted or (known and PREFER_KNOWN_DELETION)) Deleted else Visible,
    corrected' = (corrected or (known and read == AnsweredVisible)),
    read' = NoRead,
    server' = server, known' = known, signal' = signal, reread' = reread,
  }
  action hear = all {
    signal,
    signal' = false, reread' = true,
    server' = server, list' = list, known' = known, read' = read, corrected' = corrected,
  }
  /** The signal follows the deletion, so the single read always answers with it. */
  action rereadLands = all {
    reread,
    reread' = false, known' = true,
    list' = if (list == NotLoaded) NotLoaded else Deleted,
    server' = server, read' = read, signal' = signal, corrected' = corrected,
  }

  action step = any { delete, ask, answer, answerLands, hear, rereadLands }

  /** Once the page has handled the deletion, the list never shows the deleted words. */
  val deletionShown = known implies list != Visible

  val neverCorrected = not(corrected)
}

module correct {
  import deletedPostMerge(PREFER_KNOWN_DELETION = true).*
}

module bugMergeAsRead {
  import deletedPostMerge(PREFER_KNOWN_DELETION = false).*
}
