// -*- mode: Bluespec; -*-
/**
 * Thread numbering and lifecycle (design spec §4, §8.1, §10; packages/domain/src/thread-lifecycle.ts).
 *
 * Concurrent `post` writes against two threads by one principal. A request is two steps, like the driver:
 *   read   — load the thread row and look up (principal, idempotency_key) across every thread (a snapshot),
 *            then decidePost() on that snapshot.
 *   commit — for a `Number` decision, the D1 batch of §4: `UPDATE threads … WHERE post_count < MAX AND
 *            is_archived = 0 AND deleted_at IS NULL RETURNING post_count` + `INSERT INTO posts …`, atomic.
 *            The INSERT can hit UNIQUE(principal, idempotency_key) (another request took the key after our
 *            read): the batch rolls back and the driver re-queries the key and answers decidePost() again.
 *            A 0-row UPDATE (the thread filled, was archived or deleted after our read) re-reads the row and
 *            the key, then answers decidePost() again (the key first: a resend of the 1000th post is a
 *            0-row UPDATE, not a UNIQUE violation).
 * archive / delete interleave anywhere. `purgeAttachments` is the effect of a deleted thread: it can fail, and
 * the `purge` marker stays `Requested` in D1 until it succeeds (the Cron rebuilds those rows and runs fx again).
 * MAX stands for 1000: the instances use 3 so random runs reach the cap.
 *
 * Mirrors thread-lifecycle.ts 1:1:
 *   Lifecycle variants   <-> ThreadLifecycle (open / full / archived / deleted{purge})
 *   transitionPosted / transitionArchive / transitionDelete / transitionPurged <-> transition() cases posted / archive / delete / purged
 *   decidePost           <-> decidePost() (duplicateOf carries the thread of the earlier post)
 *   purge                <-> running fx(deleted{purge: requested}) and dispatching `purged` on success
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-numbering.qnt
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                       # holds
 *   mise exec -- quint run specs/thread-numbering.qnt --main=bugIgnoreUniqueViolation --invariant=keyNeverAdvances --max-samples 10000          # violated (bug instance)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=bugTrustSnapshot --invariant=withinCap --max-samples 10000                         # violated (bug instance)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=bugKeyIgnoresThread --invariant=duplicateNamesOwnThread --max-samples 10000        # violated (bug instance)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=bugPurgeOnce --invariant=purgeDoneOnlyWhenPurged --max-samples 10000              # violated (bug instance)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverFull --max-samples 10000                                 # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverDuplicateReply --max-samples 10000                       # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverRejectedFull --max-samples 10000                         # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverUniqueRollback --max-samples 10000                       # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverStaleCommit --max-samples 10000                          # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverKeyInUse --max-samples 10000                             # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverPurged --max-samples 10000                               # violated by design (witness)
 */
module threadNumbering {
  const MAX: int
  /** false: the INSERT ignores UNIQUE(principal, idempotency_key) (a missing constraint, or a driver that commits anyway). */
  const UNIQUE_ENFORCED: bool
  /** false: the UPDATE trusts the read snapshot instead of re-checking post_count / is_archived / deleted_at. */
  const CONDITIONAL_UPDATE: bool
  /** false: decidePost treats a key used on another thread as a duplicate of this thread. */
  const KEY_CHECKS_THREAD: bool
  /** false: delete marks the purge done at once, as if the effect could not fail (fire and forget). */
  const PURGE_MARKER: bool

  type Purge = Requested | Done
  type Lifecycle = Open(int) | Full | Archived(int) | Deleted({ lastNo: int, purge: Purge })
  type KeyHit = Miss | Hit({ thread: str, no: int })
  type Decision = Number(int) | Duplicate(int) | RejectFull | RejectArchived | RejectNotFound | RejectKeyInUse
  /** key "" = no idempotency_key. `decision` is meaningful once `read` is true. */
  type Request = { id: int, thread: str, key: str, read: bool, decision: Decision }
  type Reply = { thread: str, key: str, decision: Decision, path: str }

  pure val THREADS = Set("A", "B")
  pure val KEYS = Set("", "a", "b")
  pure val MAX_REQUESTS = 8

  var state: str -> Lifecycle
  /** Post numbers of each thread in commit order. */
  var posts: str -> List[int]
  /** Ghost: the idempotency key each committed post carried. */
  var postKeys: str -> List[str]
  /** Ghost: whether the attachments of a deleted thread were really purged from R2. */
  var purged: str -> bool
  /** Ghost: the last reply, for the invariants and witnesses. */
  var lastReply: Reply
  var requests: Set[Request]
  var sent: int

  pure def lastNoOf(s: Lifecycle): int = match s {
    | Open(n) => n
    | Full => MAX
    | Archived(n) => n
    | Deleted(d) => d.lastNo
  }

  pure def deleted(n: int): Lifecycle = Deleted({ lastNo: n, purge: if (PURGE_MARKER) Requested else Done })

  // --- transition() ---
  pure def transitionPosted(s: Lifecycle): Lifecycle = match s {
    | Open(n) => if (n + 1 >= MAX) Full else Open(n + 1)
    | Full => s
    | Archived(_) => s
    | Deleted(_) => s
  }

  pure def transitionArchive(s: Lifecycle): Lifecycle = match s {
    | Open(n) => Archived(n)
    | Full => Archived(MAX)
    | Archived(_) => s
    | Deleted(_) => s
  }

  pure def transitionDelete(s: Lifecycle): Lifecycle = match s {
    | Open(n) => deleted(n)
    | Full => deleted(MAX)
    | Archived(n) => deleted(n)
    | Deleted(_) => s
  }

  pure def transitionPurged(s: Lifecycle): Lifecycle = match s {
    | Open(_) => s
    | Full => s
    | Archived(_) => s
    | Deleted(d) => Deleted({ ...d, purge: Done })
  }

  // --- decidePost(): the key lookup comes before the cap, so a retry after the thread filled is still a duplicate ---
  pure def decidePost(thread: str, s: Lifecycle, hit: KeyHit): Decision = match s {
    | Deleted(_) => RejectNotFound
    | _ => match hit {
        | Hit(h) => if (h.thread == thread or not(KEY_CHECKS_THREAD)) Duplicate(h.no) else RejectKeyInUse
        | Miss => match s {
            | Open(n) => Number(n + 1)
            | Full => RejectFull
            | Archived(_) => RejectArchived
            | Deleted(_) => RejectNotFound
          }
      }
  }

  /** The (principal, idempotency_key) row, across every thread. */
  def lookupKey(key: str): KeyHit =
    if (key == "") Miss
    else THREADS.fold(Miss, (found, t) => postKeys.get(t).indices().fold(found, (acc, i) =>
      if (postKeys.get(t)[i] == key) Hit({ thread: t, no: posts.get(t)[i] }) else acc))

  def reply(req: Request, decision: Decision, path: str): Reply = { thread: req.thread, key: req.key, decision: decision, path: path }

  action unchangedPosts = all { posts' = posts, postKeys' = postKeys }

  action init = all {
    state' = THREADS.mapBy(_ => Open(0)),
    posts' = THREADS.mapBy(_ => List()),
    postKeys' = THREADS.mapBy(_ => List()),
    purged' = THREADS.mapBy(_ => false),
    lastReply' = { thread: "", key: "", decision: RejectNotFound, path: "init" },
    requests' = Set(),
    sent' = 0,
  }

  /** A client sends a write (any number may be in flight); a resend reuses a key that already committed. */
  action send = {
    nondet thread = THREADS.oneOf()
    nondet key = KEYS.oneOf()
    all {
      sent < MAX_REQUESTS,
      requests' = requests.union(Set({ id: sent, thread: thread, key: key, read: false, decision: RejectNotFound })),
      sent' = sent + 1,
      state' = state, unchangedPosts, purged' = purged, lastReply' = lastReply,
    }
  }

  /** Read the row and the key; anything but `Number` is answered right away. */
  action read = all {
    requests.exists(r => not(r.read)),
    nondet req = requests.filter(r => not(r.read)).oneOf()
    val decision = decidePost(req.thread, state.get(req.thread), lookupKey(req.key))
    all {
      match decision {
        | Number(_) => all {
            requests' = requests.exclude(Set(req)).union(Set({ ...req, read: true, decision: decision })),
            lastReply' = lastReply,
          }
        | _ => all { requests' = requests.exclude(Set(req)), lastReply' = reply(req, decision, "read") }
      },
      state' = state, unchangedPosts, purged' = purged, sent' = sent,
    }
  }

  /** The D1 batch for a `Number` decision. */
  action commit = all {
    requests.exists(r => r.read),
    nondet req = requests.filter(r => r.read).oneOf()
    val current = state.get(req.thread)
    val updatable = if (CONDITIONAL_UPDATE) (match current { | Open(_) => true | _ => false }) else true
    val no = if (CONDITIONAL_UPDATE) lastNoOf(current) + 1 else (match req.decision { | Number(n) => n | _ => 0 })
    val keyTaken = UNIQUE_ENFORCED and lookupKey(req.key) != Miss
    all {
      requests' = requests.exclude(Set(req)),
      if (not(updatable)) all {
        // 0 rows updated: re-read the row and the key.
        lastReply' = reply(req, decidePost(req.thread, current, lookupKey(req.key)), "stale"),
        state' = state, unchangedPosts,
      } else if (keyTaken) all {
        // UNIQUE violation: the batch rolls back; re-query the key.
        lastReply' = reply(req, decidePost(req.thread, current, lookupKey(req.key)), "unique"),
        state' = state, unchangedPosts,
      } else all {
        lastReply' = reply(req, Number(no), "commit"),
        posts' = posts.set(req.thread, posts.get(req.thread).append(no)),
        postKeys' = postKeys.set(req.thread, postKeys.get(req.thread).append(req.key)),
        state' = state.set(req.thread, transitionPosted(current)),
      },
      purged' = purged, sent' = sent,
    }
  }

  action archive = {
    nondet thread = THREADS.oneOf()
    all {
      state' = state.set(thread, transitionArchive(state.get(thread))),
      unchangedPosts, purged' = purged, lastReply' = lastReply, requests' = requests, sent' = sent,
    }
  }

  action delete = {
    nondet thread = THREADS.oneOf()
    all {
      state' = state.set(thread, transitionDelete(state.get(thread))),
      unchangedPosts, purged' = purged, lastReply' = lastReply, requests' = requests, sent' = sent,
    }
  }

  /** fx(deleted{purge: requested}) = purgeAttachments, run after delete_thread or by the Cron; R2 may fail. */
  action purge = {
    nondet thread = THREADS.oneOf()
    nondet ok = Set(true, false).oneOf()
    all {
      match state.get(thread) {
        | Deleted(d) => d.purge == Requested
        | _ => false
      },
      if (ok) all {
        purged' = purged.set(thread, true),
        state' = state.set(thread, transitionPurged(state.get(thread))),
      } else all { purged' = purged, state' = state },
      unchangedPosts, lastReply' = lastReply, requests' = requests, sent' = sent,
    }
  }

  action step = any { send, send, read, read, commit, commit, archive, delete, purge }

  // --- invariants ---
  val gapFree = THREADS.forall(t => posts.get(t).indices().forall(i => posts.get(t)[i] == i + 1))
  val noDuplicates = THREADS.forall(t => posts.get(t).indices().forall(i => posts.get(t).indices().forall(j => i == j or posts.get(t)[i] != posts.get(t)[j])))
  val withinCap = THREADS.forall(t => posts.get(t).length() <= MAX)
  /** UNIQUE(principal, idempotency_key) is global: a key numbers at most one post in any thread. */
  val keyNeverAdvances = KEYS.forall(k => k == "" or THREADS.fold(0, (n, t) => n + postKeys.get(t).indices().filter(i => postKeys.get(t)[i] == k).size()) <= 1)
  val lastNoMatches = THREADS.forall(t => lastNoOf(state.get(t)) == posts.get(t).length())
  val fullOnlyAtCap = THREADS.forall(t => match state.get(t) {
    | Open(n) => n < MAX
    | Full => posts.get(t).length() == MAX
    | Archived(_) => true
    | Deleted(_) => true
  })
  /** A `duplicate` reply names a post of the same thread that carried the same key. */
  val duplicateNamesOwnThread = match lastReply.decision {
    | Duplicate(no) => posts.get(lastReply.thread).indices().exists(i => posts.get(lastReply.thread)[i] == no and postKeys.get(lastReply.thread)[i] == lastReply.key)
    | _ => true
  }
  /** The marker says done only after R2 really dropped the attachments; until then the Cron retries. */
  val purgeDoneOnlyWhenPurged = THREADS.forall(t => match state.get(t) {
    | Deleted(d) => d.purge == Done implies purged.get(t)
    | _ => true
  })
  val safety = gapFree and noDuplicates and withinCap and keyNeverAdvances and lastNoMatches and fullOnlyAtCap and duplicateNamesOwnThread and purgeDoneOnlyWhenPurged

  // --- reachability witnesses (violated by design) ---
  val neverFull = THREADS.forall(t => state.get(t) != Full)
  val neverDuplicateReply = match lastReply.decision { | Duplicate(_) => false | _ => true }
  val neverRejectedFull = lastReply.decision != RejectFull
  val neverUniqueRollback = lastReply.path != "unique"
  val neverStaleCommit = lastReply.path != "stale"
  val neverKeyInUse = lastReply.decision != RejectKeyInUse
  val neverPurged = THREADS.forall(t => not(purged.get(t)))
}

module correct {
  import threadNumbering(MAX = 3, UNIQUE_ENFORCED = true, CONDITIONAL_UPDATE = true, KEY_CHECKS_THREAD = true, PURGE_MARKER = true).*
}

module bugIgnoreUniqueViolation {
  import threadNumbering(MAX = 3, UNIQUE_ENFORCED = false, CONDITIONAL_UPDATE = true, KEY_CHECKS_THREAD = true, PURGE_MARKER = true).*
}

module bugTrustSnapshot {
  import threadNumbering(MAX = 3, UNIQUE_ENFORCED = true, CONDITIONAL_UPDATE = false, KEY_CHECKS_THREAD = true, PURGE_MARKER = true).*
}

module bugKeyIgnoresThread {
  import threadNumbering(MAX = 3, UNIQUE_ENFORCED = true, CONDITIONAL_UPDATE = true, KEY_CHECKS_THREAD = false, PURGE_MARKER = true).*
}

module bugPurgeOnce {
  import threadNumbering(MAX = 3, UNIQUE_ENFORCED = true, CONDITIONAL_UPDATE = true, KEY_CHECKS_THREAD = true, PURGE_MARKER = false).*
}
