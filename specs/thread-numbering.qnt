// -*- mode: Bluespec; -*-
/**
 * Thread numbering and lifecycle (design spec §4, §10; packages/domain/src/thread-lifecycle.ts).
 *
 * Concurrent `post` / `create_thread` writes against one thread. Each write is the D1 batch of §4
 * (`UPDATE threads … post_count < 1000 … RETURNING` + `INSERT … WHERE changes() = 1`), so `commit`
 * is one atomic step; concurrency is the arbitrary order in which in-flight requests commit.
 * `retry` resends with the same (principal, idempotency_key). MAX stands for 1000: the instances use 3
 * so random runs reach the cap.
 *
 * Mirrors thread-lifecycle.ts 1:1:
 *   Lifecycle variants   <-> ThreadLifecycle (open / full / archived / deleted)
 *   transitionPosted / transitionArchive / transitionDelete <-> transition() cases posted / archive / delete
 *   decidePost           <-> decidePost()
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-numbering.qnt
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 20       # holds
 *   mise exec -- quint run specs/thread-numbering.qnt --main=bugNoKeyCheck --invariant=keyNeverAdvances --max-samples 10000      # violated (bug instance)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverFull --max-samples 10000                    # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverDuplicateReply --max-samples 10000          # violated by design (witness)
 *   mise exec -- quint run specs/thread-numbering.qnt --main=correct --invariant=neverRejectedFull --max-samples 10000            # violated by design (witness)
 */
module threadNumbering {
  const MAX: int
  /** false models a write path that skips the (principal, idempotency_key) lookup. */
  const CHECK_KEYS: bool

  type Lifecycle = Open(int) | Full | Archived(int) | Deleted(int)
  type Decision = Number(int) | Duplicate(int) | RejectFull | RejectArchived | RejectNotFound
  /** key "" = no idempotency_key. */
  type Request = { id: int, key: str }

  pure val KEYS = Set("", "a", "b")
  pure val MAX_REQUESTS = 8

  var state: Lifecycle
  /** Post numbers in commit order. */
  var posts: List[int]
  /** Ghost: the idempotency key each committed post carried. */
  var postKeys: List[str]
  /** Ghost: the decision of the last commit, for the witnesses. */
  var lastDecision: Decision
  var requests: Set[Request]
  var sent: int

  pure def lastNoOf(s: Lifecycle): int = match s {
    | Open(n) => n
    | Full => MAX
    | Archived(n) => n
    | Deleted(n) => n
  }

  // --- transition() ---
  pure def transitionPosted(s: Lifecycle): Lifecycle = match s {
    | Open(n) => if (n + 1 >= MAX) Full else Open(n + 1)
    | Full => Full
    | Archived(n) => Archived(n)
    | Deleted(n) => Deleted(n)
  }

  pure def transitionArchive(s: Lifecycle): Lifecycle = match s {
    | Open(n) => Archived(n)
    | Full => Archived(MAX)
    | Archived(n) => Archived(n)
    | Deleted(n) => Deleted(n)
  }

  pure def transitionDelete(s: Lifecycle): Lifecycle = match s {
    | Open(n) => Deleted(n)
    | Full => Deleted(MAX)
    | Archived(n) => Deleted(n)
    | Deleted(n) => Deleted(n)
  }

  // --- decidePost(): the key lookup comes before the cap, so a retry after the thread filled is still a duplicate ---
  pure def decidePost(s: Lifecycle, duplicateOf: int): Decision = match s {
    | Deleted(_) => RejectNotFound
    | Open(n) => if (duplicateOf > 0) Duplicate(duplicateOf) else Number(n + 1)
    | Full => if (duplicateOf > 0) Duplicate(duplicateOf) else RejectFull
    | Archived(_) => if (duplicateOf > 0) Duplicate(duplicateOf) else RejectArchived
  }

  pure def lookupKey(ps: List[int], ks: List[str], key: str): int =
    if (key == "" or not(CHECK_KEYS)) 0
    else ks.indices().fold(0, (found, i) => if (ks[i] == key) ps[i] else found)

  action init = all {
    state' = Open(0),
    posts' = List(),
    postKeys' = List(),
    lastDecision' = RejectNotFound,
    requests' = Set(),
    sent' = 0,
  }

  /** A client sends a write; any number may be in flight at once. */
  action send = all {
    sent < MAX_REQUESTS,
    nondet key = KEYS.oneOf()
    requests' = requests.union(Set({ id: sent, key: key })),
    sent' = sent + 1,
    state' = state, posts' = posts, postKeys' = postKeys, lastDecision' = lastDecision,
  }

  /** A client resends with a key that already committed (the response was lost). */
  action retry = all {
    sent < MAX_REQUESTS,
    postKeys.indices().exists(i => postKeys[i] != ""),
    nondet i = postKeys.indices().filter(j => postKeys[j] != "").oneOf()
    requests' = requests.union(Set({ id: sent, key: postKeys[i] })),
    sent' = sent + 1,
    state' = state, posts' = posts, postKeys' = postKeys, lastDecision' = lastDecision,
  }

  /** One D1 batch, atomic. */
  action commit = all {
    requests != Set(),
    nondet req = requests.oneOf()
    val decision = decidePost(state, lookupKey(posts, postKeys, req.key))
    all {
      requests' = requests.exclude(Set(req)),
      lastDecision' = decision,
      sent' = sent,
      match decision {
        | Number(no) => all {
            posts' = posts.append(no),
            postKeys' = postKeys.append(req.key),
            state' = transitionPosted(state),
          }
        | Duplicate(_) => all { posts' = posts, postKeys' = postKeys, state' = state }
        | RejectFull => all { posts' = posts, postKeys' = postKeys, state' = state }
        | RejectArchived => all { posts' = posts, postKeys' = postKeys, state' = state }
        | RejectNotFound => all { posts' = posts, postKeys' = postKeys, state' = state }
      },
    }
  }

  action archive = all {
    state' = transitionArchive(state),
    posts' = posts, postKeys' = postKeys, lastDecision' = lastDecision, requests' = requests, sent' = sent,
  }

  action delete = all {
    state' = transitionDelete(state),
    posts' = posts, postKeys' = postKeys, lastDecision' = lastDecision, requests' = requests, sent' = sent,
  }

  action step = any { send, retry, commit, commit, commit, archive, delete }

  // --- invariants ---
  val gapFree = posts.indices().forall(i => posts[i] == i + 1)
  val noDuplicates = posts.indices().forall(i => posts.indices().forall(j => i == j or posts[i] != posts[j]))
  val withinCap = posts.length() <= MAX
  val keyNeverAdvances = KEYS.forall(k => k == "" or postKeys.indices().filter(i => postKeys[i] == k).size() <= 1)
  val lastNoMatches = lastNoOf(state) == posts.length()
  val fullOnlyAtCap = match state {
    | Open(n) => n < MAX
    | Full => posts.length() == MAX
    | Archived(_) => true
    | Deleted(_) => true
  }
  val safety = gapFree and noDuplicates and withinCap and keyNeverAdvances and lastNoMatches and fullOnlyAtCap

  // --- reachability witnesses (violated by design) ---
  val neverFull = state != Full
  val neverDuplicateReply = match lastDecision { | Duplicate(_) => false | _ => true }
  val neverRejectedFull = lastDecision != RejectFull
}

module correct {
  import threadNumbering(MAX = 3, CHECK_KEYS = true).*
}

module bugNoKeyCheck {
  import threadNumbering(MAX = 3, CHECK_KEYS = false).*
}
