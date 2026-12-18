// -*- mode: Bluespec; -*-
/**
 * hot_threads paging (plan docs/superpowers/plans/2026-12-19-hot-latest.md).
 *
 * hot_threads ranks threads by the posts inside a time window, in one of two orders:
 *   - momentum: (posts in the window, latest post in the window, id), highest first
 *   - latest:   (latest post in the window, id), newest first
 * Both keys are aggregates of the window's posts, so they move whenever a post is written or the window slides.
 * The first page therefore fixes the window's end (`until`) and the cursor carries it (domain hot-cursor.ts):
 * later pages aggregate over [until - WINDOW, until] and read strictly beyond the last key (`(key…, id) < (?…)`).
 * A post written after the first page lands after `until` and never joins; the window no longer slides.
 * FROZEN = false models aggregating over the live window [now - WINDOW, now] and loses the no-gap guarantee.
 * A moderation delete still lowers a frozen key (DELETES): a thread may then come back on a later page.
 * The model writes every later post after `until`; a post in the same millisecond as `until` (the bound is
 * inclusive) or from a skewed clock can still join later pages, as created_at keys can in keyset-paging.qnt.
 * A client can forge a cursor (FORGES): the guard (GUARDED, decodeHotCursor) takes only `until <= now` and a key
 * inside [until - WINDOW, until]. Without it a future `until` keeps later posts inside the window and pages repeat.
 * A past `until` stays allowed: it reads a closed window, which no later post can join.
 *
 * Reader automaton (the client loop; the server is stateless):
 *   Reader  <-> Idle | Paging(cursor) | Done
 *   transition(Open | PageLoaded{more, next})   fx(Paging(c)) = fetch(c)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/hot-paging.qnt
 *   mise exec -- quint run specs/hot-paging.qnt --main=correctMomentum --invariant=safety --max-samples 5000 --max-steps 14   # holds
 *   mise exec -- quint run specs/hot-paging.qnt --main=correctLatest --invariant=safety --max-samples 5000 --max-steps 14     # holds
 *   mise exec -- quint run specs/hot-paging.qnt --main=bugLiveMomentum --invariant=initialRowsSeen --max-samples 5000 --max-steps 14 # violated (bug instance)
 *   mise exec -- quint run specs/hot-paging.qnt --main=bugLiveLatest --invariant=initialRowsSeen --max-samples 5000 --max-steps 14   # violated (bug instance)
 *   mise exec -- quint run specs/hot-paging.qnt --main=bugForgedMomentum --invariant=safety --max-samples 5000 --max-steps 14    # violated (bug instance)
 *   mise exec -- quint run specs/hot-paging.qnt --main=deleteMomentum --invariant=noDuplicates --max-samples 5000 --max-steps 14     # violated by design (witness)
 *   mise exec -- quint run specs/hot-paging.qnt --main=correctMomentum --invariant=neverDone --max-samples 5000 --max-steps 14        # violated by design (witness)
 *   mise exec -- quint run specs/hot-paging.qnt --main=correctLatest --invariant=neverPostWhilePaging --max-samples 5000 --max-steps 14 # violated by design (witness)
 */
module hotPaging {
  /** true: momentum order (count first); false: latest order (latest post first). */
  const MOMENTUM: bool
  /** true: later pages aggregate over the window the first page fixed; false: over the live window. */
  const FROZEN: bool
  /** true lets a moderator delete a post while the reader pages. */
  const DELETES: bool
  /** true lets a client continue from a cursor it made up (any `until` up to MAX_NOW). */
  const FORGES: bool
  /** true: the server takes a cursor only when its `until` is not ahead of now (and its key is in its window). */
  const GUARDED: bool

  type Key = { count: int, last: int, id: int }
  type Cursor = Begin | At(Key)
  type Reader = Idle | Paging(Cursor) | Done
  type Event = Open | PageLoaded({ more: bool, next: Key })
  type Post = { thread: int, at: int, live: bool }

  pure val LIMIT = 1
  pure val WINDOW = 3
  pure val THREADS = Set(1, 2, 3, 4)
  pure val MAX_NOW = 10
  pure val NO_KEY: Key = { count: 0, last: 0, id: 0 }

  var posts: List[Post]
  var now: int
  var reader: Reader
  /** The window's end the first page fixed. */
  var until: int
  /** Ghosts: threads returned so far (in order) with their keys, threads ranked at the first page, a post written while paging. */
  var seen: List[int]
  var seenKeys: List[Key]
  var start: Set[int]
  var postedWhilePaging: bool
  var deletedWhilePaging: bool

  // --- keys ---
  /** The thread's key over [lo, hi]: live posts counted (momentum only) and the latest of them. */
  def keyIn(ps: List[Post], t: int, lo: int, hi: int): Key =
    val inWindow = ps.foldl(List(), (out, p) => if (p.thread == t and p.live and p.at >= lo and p.at <= hi) out.append(p.at) else out)
    {
      count: if (MOMENTUM) inWindow.length() else 0,
      last: inWindow.foldl(0, (m, at) => if (at > m) at else m),
      id: t,
    }
  def hasPosts(ps: List[Post], t: int, lo: int, hi: int): bool =
    ps.foldl(false, (hit, p) => hit or (p.thread == t and p.live and p.at >= lo and p.at <= hi))

  /** `a` comes before `b` in the reading order (highest first). */
  pure def before(a: Key, b: Key): bool =
    a.count > b.count or (a.count == b.count and (a.last > b.last or (a.last == b.last and a.id > b.id)))
  pure def first(s: Set[Key]): Key = s.fold(NO_KEY, (best, k) => if (best == NO_KEY or before(k, best)) k else best)
  pure def takeN(s: Set[Key], n: int): List[Key] =
    range(0, n).foldl({ out: List(), rest: s }, (acc, _) =>
      if (acc.rest == Set()) acc else { val k = first(acc.rest) { out: acc.out.append(k), rest: acc.rest.exclude(Set(k)) } }
    ).out

  // --- transition() / fx() ---
  pure def transition(r: Reader, e: Event): Reader = match r {
    | Idle => match e { | Open => Paging(Begin) | PageLoaded(_) => r }
    | Paging(_) => match e { | Open => r | PageLoaded(p) => if (p.more) Paging(At(p.next)) else Done }
    | Done => r
  }
  pure def fetchOf(r: Reader): Set[Cursor] = match r { | Paging(c) => Set(c) | Idle => Set() | Done => Set() }

  /** The window the server aggregates over for a page. */
  def windowEnd: int = if (FROZEN) until else now
  def ranked(lo: int, hi: int): Set[Key] = THREADS.filter(t => hasPosts(posts, t, lo, hi)).map(t => keyIn(posts, t, lo, hi))

  def answer(c: Cursor): { items: List[Key], more: bool, next: Key } =
    val hi = windowEnd
    val present = ranked(hi - WINDOW, hi)
    val window = match c { | Begin => takeN(present, LIMIT + 1) | At(k) => takeN(present.filter(x => before(k, x)), LIMIT + 1) }
    val items = if (window.length() > LIMIT) window.slice(0, LIMIT) else window
    { items: items, more: window.length() > LIMIT, next: if (items.length() == 0) NO_KEY else items[items.length() - 1] }

  action init = all {
    posts' = List({ thread: 1, at: 1, live: true }, { thread: 2, at: 2, live: true }, { thread: 2, at: 3, live: true }, { thread: 3, at: 3, live: true }, { thread: 4, at: 4, live: true }),
    now' = 4,
    reader' = Idle,
    until' = 0,
    seen' = List(), seenKeys' = List(), start' = Set(), postedWhilePaging' = false, deletedWhilePaging' = false,
  }

  /** decodeHotCursor's bound: the window's end has passed; the key's latest post is inside the window. */
  pure def cursorAccepted(u: int, k: Key, n: int): bool = u <= n and k.last >= u - WINDOW and k.last <= u

  action open = all {
    reader == Idle,
    reader' = transition(reader, Open),
    until' = now,
    start' = THREADS.filter(t => hasPosts(posts, t, now - WINDOW, now)),
    posts' = posts, now' = now, seen' = seen, seenKeys' = seenKeys, postedWhilePaging' = postedWhilePaging, deletedWhilePaging' = deletedWhilePaging,
  }

  /** The driver runs fx: fetch the page at the cursor, then dispatch PageLoaded. */
  action readPage = all {
    fetchOf(reader) != Set(),
    nondet c = fetchOf(reader).oneOf()
    val a = answer(c)
    all {
      reader' = transition(reader, PageLoaded({ more: a.more, next: a.next })),
      seen' = seen.concat(a.items.foldl(List(), (out, k) => out.append(k.id))),
      seenKeys' = seenKeys.concat(a.items),
    },
    posts' = posts, now' = now, until' = until, start' = start, postedWhilePaging' = postedWhilePaging, deletedWhilePaging' = deletedWhilePaging,
  }

  /** Time moves on, and a post is written at the new instant (created_at is after every earlier read). */
  action post = all {
    now < MAX_NOW,
    nondet t = THREADS.oneOf()
    all {
      posts' = posts.append({ thread: t, at: now + 1, live: true }),
      postedWhilePaging' = (postedWhilePaging or reader != Idle),
    },
    now' = now + 1,
    reader' = reader, until' = until, seen' = seen, seenKeys' = seenKeys, start' = start, deletedWhilePaging' = deletedWhilePaging,
  }

  /** Time moves on without a post (the live window slides). */
  action tick = all {
    now < MAX_NOW,
    now' = now + 1,
    posts' = posts, reader' = reader, until' = until, seen' = seen, seenKeys' = seenKeys, start' = start, postedWhilePaging' = postedWhilePaging, deletedWhilePaging' = deletedWhilePaging,
  }

  /** A moderator deletes one live post (soft delete: the live filter hides it). */
  action deletePost = all {
    DELETES,
    nondet i = posts.indices().filter(j => posts[j].live).oneOf()
    all {
      posts' = posts.replaceAt(i, { ...posts[i], live: false }),
      deletedWhilePaging' = (deletedWhilePaging or reader != Idle),
    },
    now' = now, reader' = reader, until' = until, seen' = seen, seenKeys' = seenKeys, start' = start, postedWhilePaging' = postedWhilePaging,
  }

  /** A client starts from a cursor it made up: any window end, any key; the server pages from it if the guard takes it. */
  action forge = all {
    FORGES,
    reader == Idle,
    nondet u = 0.to(MAX_NOW).oneOf()
    nondet t = THREADS.oneOf()
    nondet last = 0.to(MAX_NOW).oneOf()
    val k = { count: if (MOMENTUM) 9 else 0, last: last, id: t }
    all {
      not(GUARDED) or cursorAccepted(u, k, now),
      reader' = Paging(At(k)),
      until' = u,
      start' = THREADS.filter(x => hasPosts(posts, x, u - WINDOW, u) and before(k, keyIn(posts, x, u - WINDOW, u))),
    },
    posts' = posts, now' = now, seen' = seen, seenKeys' = seenKeys, postedWhilePaging' = postedWhilePaging, deletedWhilePaging' = deletedWhilePaging,
  }

  action step = any { open, forge, readPage, post, tick, deletePost }

  // --- invariants ---
  def distinct(l: List[int]): bool = l.length() == l.foldl(Set(), (s, x) => s.union(Set(x))).size()
  /** No thread is returned twice. */
  val noDuplicates = distinct(seen)
  /** Once done, every thread the first page's window held has been returned. */
  val initialRowsSeen = reader != Done or start.forall(t => seen.foldl(false, (hit, x) => hit or x == t))
  /** Pages follow the order: each returned key comes strictly after the previous one. */
  val pagesFollowOrder = seenKeys.indices().exclude(Set(0)).forall(j => before(seenKeys[j - 1], seenKeys[j]))
  val safety = noDuplicates and initialRowsSeen and pagesFollowOrder

  // --- reachability witnesses (violated by design) ---
  val neverDone = reader != Done
  val neverPostWhilePaging = not(postedWhilePaging)
}

module correctMomentum {
  import hotPaging(MOMENTUM = true, FROZEN = true, DELETES = false, FORGES = true, GUARDED = true).*
}

module correctLatest {
  import hotPaging(MOMENTUM = false, FROZEN = true, DELETES = false, FORGES = true, GUARDED = true).*
}

module bugLiveMomentum {
  import hotPaging(MOMENTUM = true, FROZEN = false, DELETES = false, FORGES = false, GUARDED = true).*
}

module bugLiveLatest {
  import hotPaging(MOMENTUM = false, FROZEN = false, DELETES = false, FORGES = false, GUARDED = true).*
}

module deleteMomentum {
  import hotPaging(MOMENTUM = true, FROZEN = true, DELETES = true, FORGES = false, GUARDED = true).*
}

module bugForgedMomentum {
  import hotPaging(MOMENTUM = true, FROZEN = true, DELETES = false, FORGES = true, GUARDED = false).*
}
