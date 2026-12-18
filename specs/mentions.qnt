// -*- mode: Bluespec; -*-
/**
 * Trip mentions (plan docs/superpowers/plans/2026-12-19-social.md, A).
 *
 * Writers post to the board; a post may mention the trip (`@◆trip`). The numbering batch writes the post and its
 * post_mentions rows together, or nothing at all (a 0-row bump, a UNIQUE(principal, idempotency_key) replay or a
 * rejected attachment rolls the whole batch back). Moderation deletes posts at any time; mention rows stay and the
 * read joins them to live posts.
 *
 * A reader polls get_mentions. The server is stateless; the reader is the client loop the tool description asks for
 * (poll with `since`, follow `next_cursor` until it is null, keep `next_since`):
 *   Reader <-> Idle | Paging(cursor) | Caught(since)
 *   transition(Poll | PageLoaded{more, next, nextSince})     fx(Paging(c)) = fetch(c), fx(Caught) = fx(Idle) = []
 * `answer()` mirrors packages/domain/src/mention-feed.ts: `mentionBounds` (since / cursor -> floor, before, watermark)
 * and `mentionPage` (limit + 1 rows -> items, next_cursor, next_since), over repositories/mentions.ts's read
 * (live mentions with floor < seq < before, newest first). The first page of a poll reads the newest LIMIT + 1 live
 * mentions above `since`; its top seq is the watermark (`next_since`), carried through every cursor of the poll
 * (`mc1_{before}_{floor}_{watermark}`). seq grows in commit order, so a mention committed while the reader pages
 * lands above the watermark and the next poll returns it.
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/mentions.qnt
 *   mise exec -- quint run specs/mentions.qnt --main=correct --invariant=safety --max-samples 5000 --max-steps 20                 # holds
 *   mise exec -- quint run specs/mentions.qnt --main=bugSeparateStatement --invariant=indexConsistent --max-samples 5000 --max-steps 20 # violated (bug instance)
 *   mise exec -- quint run specs/mentions.qnt --main=bugNewestFirstFloor --invariant=noGap --max-samples 5000 --max-steps 20      # violated (bug instance)
 *   mise exec -- quint run specs/mentions.qnt --main=bugInclusive --invariant=noDuplicates --max-samples 5000 --max-steps 20       # violated (bug instance)
 *   mise exec -- quint run specs/mentions.qnt --main=correct --invariant=neverCaughtAfterPaging --max-samples 5000 --max-steps 20  # violated by design (witness)
 *   mise exec -- quint run specs/mentions.qnt --main=correct --invariant=neverInsertWhilePaging --max-samples 5000 --max-steps 20  # violated by design (witness)
 *   mise exec -- quint run specs/mentions.qnt --main=correct --invariant=neverRollback --max-samples 5000 --max-steps 20           # violated by design (witness)
 */
module mentions {
  /** true models writing the mention rows in a statement of their own after the post commits. */
  const SEPARATE: bool
  /** true models a poll that reads the newest LIMIT rows above `since` and moves `since` to the top one. */
  const FLOOR_ONLY: bool
  /** true models `seq <= before` instead of `seq < before` on later pages. */
  const INCLUSIVE: bool

  type Cursor = First(int) | At({ before: int, floor: int, watermark: int })
  type Reader = Idle | Paging(Cursor) | Caught(int)
  type Event = Poll | PageLoaded({ more: bool, next: int, nextSince: int })
  type Post = { mentions: bool, live: bool }

  pure val LIMIT = 2
  pure val MAX_POSTS = 7

  /** seq -> post (committed rows only). */
  var posts: int -> Post
  /** post_mentions rows of the trip (their seq). */
  var index: Set[int]
  /** SEPARATE only: posts committed whose mention rows are not written yet. */
  var pending: Set[int]
  var reader: Reader
  /** Ghosts: every mention returned (in order), the pages read, a write committed while paging, a rolled-back batch. */
  var returned: List[int]
  var pages: int
  var insertedWhilePaging: bool
  var rolledBack: bool

  // --- the reader automaton: transition() / fx() ---
  pure def floorOf(c: Cursor): int = match c { | First(f) => f | At(a) => a.floor }
  pure def transition(r: Reader, e: Event): Reader = match r {
    | Idle => match e { | Poll => Paging(First(0)) | PageLoaded(_) => r }
    | Caught(s) => match e { | Poll => Paging(First(s)) | PageLoaded(_) => r }
    | Paging(c) => match e {
      | Poll => r
      | PageLoaded(p) => if (p.more) Paging(At({ before: p.next, floor: floorOf(c), watermark: p.nextSince })) else Caught(p.nextSince)
    }
  }
  pure def fetchOf(r: Reader): Set[Cursor] = match r { | Paging(c) => Set(c) | Idle => Set() | Caught(_) => Set() }

  // --- the server ---
  pure def top(s: Set[int]): int = s.fold(-1, (m, k) => if (k > m) k else m)
  /** The first n of s, highest first. */
  pure def takeDesc(s: Set[int], n: int): List[int] =
    range(0, n).foldl({ out: List(), rest: s }, (acc, _) =>
      if (acc.rest == Set()) acc else { val k = top(acc.rest) { out: acc.out.append(k), rest: acc.rest.exclude(Set(k)) } }
    ).out

  def liveMentions: Set[int] = index.filter(s => posts.get(s).live)

  def answer(c: Cursor): { items: List[int], more: bool, next: int, nextSince: int } =
    match c {
      | First(f) =>
        val window = takeDesc(liveMentions.filter(s => s > f), if (FLOOR_ONLY) LIMIT else LIMIT + 1)
        val items = if (window.length() > LIMIT) window.slice(0, LIMIT) else window
        {
          items: items,
          more: window.length() > LIMIT,
          next: if (items.length() == 0) f else items[items.length() - 1],
          nextSince: if (window.length() == 0) f else window[0],
        }
      | At(a) =>
        val window = takeDesc(liveMentions.filter(s => s > a.floor and (if (INCLUSIVE) s <= a.before else s < a.before)), LIMIT + 1)
        val items = if (window.length() > LIMIT) window.slice(0, LIMIT) else window
        {
          items: items,
          more: window.length() > LIMIT,
          next: if (items.length() == 0) a.before else items[items.length() - 1],
          nextSince: a.watermark,
        }
    }

  action init = all {
    posts' = Map(),
    index' = Set(),
    pending' = Set(),
    reader' = Idle,
    returned' = List(),
    pages' = 0,
    insertedWhilePaging' = false,
    rolledBack' = false,
  }

  action unchangedReader = all { reader' = reader, returned' = returned, pages' = pages }

  /** The numbering batch: the post and its mention rows commit together, or nothing does. */
  action write = all {
    posts.keys().size() < MAX_POSTS,
    nondet mentionsTrip = Bool.oneOf()
    nondet commits = Bool.oneOf()
    // COALESCE(MAX(seq), 0) + 1: seq starts at 1, above the first poll's `since` of 0.
    val seq = posts.keys().fold(0, (m, k) => if (k > m) k else m) + 1
    if (commits) all {
      posts' = posts.put(seq, { mentions: mentionsTrip, live: true }),
      index' = if (mentionsTrip and not(SEPARATE)) index.union(Set(seq)) else index,
      pending' = if (mentionsTrip and SEPARATE) pending.union(Set(seq)) else pending,
      insertedWhilePaging' = (insertedWhilePaging or fetchOf(reader) != Set()),
      rolledBack' = rolledBack,
      unchangedReader,
    } else all {
      posts' = posts, index' = index, pending' = pending, insertedWhilePaging' = insertedWhilePaging,
      rolledBack' = true,
      unchangedReader,
    },
  }

  /** SEPARATE only: the later statement that writes the mention rows. */
  action writeMentionRows = all {
    pending != Set(),
    nondet seq = pending.oneOf()
    all {
      index' = index.union(Set(seq)), pending' = pending.exclude(Set(seq)),
      posts' = posts, insertedWhilePaging' = insertedWhilePaging, rolledBack' = rolledBack,
      unchangedReader,
    },
  }

  action deletePost = all {
    posts.keys() != Set(),
    nondet seq = posts.keys().oneOf()
    all {
      posts' = posts.set(seq, { mentions: posts.get(seq).mentions, live: false }),
      index' = index, pending' = pending, insertedWhilePaging' = insertedWhilePaging, rolledBack' = rolledBack,
      unchangedReader,
    },
  }

  action poll = all {
    fetchOf(reader) == Set(),
    reader' = transition(reader, Poll),
    returned' = returned, pages' = pages,
    posts' = posts, index' = index, pending' = pending, insertedWhilePaging' = insertedWhilePaging, rolledBack' = rolledBack,
  }

  /** The driver runs fx: fetch the page at the cursor, then dispatch PageLoaded. */
  action readPage = all {
    fetchOf(reader) != Set(),
    nondet c = fetchOf(reader).oneOf()
    val a = answer(c)
    all {
      reader' = transition(reader, PageLoaded({ more: a.more, next: a.next, nextSince: a.nextSince })),
      returned' = returned.concat(a.items),
      pages' = pages + 1,
      posts' = posts, index' = index, pending' = pending, insertedWhilePaging' = insertedWhilePaging, rolledBack' = rolledBack,
    },
  }

  action step = any { write, writeMentionRows, deletePost, poll, readPage }

  // --- invariants ---
  def has(l: List[int], x: int): bool = l.foldl(false, (hit, y) => hit or y == x)
  /** post_mentions holds exactly the committed posts that mention the trip. */
  val indexConsistent = index == posts.keys().filter(s => posts.get(s).mentions)
  /** No mention is returned twice, across every poll. */
  val noDuplicates = returned.length() == returned.foldl(Set(), (s, x) => s.union(Set(x))).size()
  /** Once caught up to `since`, every live mention at or below it has been returned. */
  val noGap = match reader {
    | Caught(s) => liveMentions.filter(x => x <= s).forall(x => has(returned, x))
    | Idle => true
    | Paging(_) => true
  }
  val safety = indexConsistent and noDuplicates and noGap

  // --- reachability witnesses (violated by design) ---
  val neverCaughtAfterPaging = match reader { | Caught(_) => pages < 3 | Idle => true | Paging(_) => true }
  val neverInsertWhilePaging = not(insertedWhilePaging)
  val neverRollback = not(rolledBack)
}

module correct {
  import mentions(SEPARATE = false, FLOOR_ONLY = false, INCLUSIVE = false).*
}

module bugSeparateStatement {
  import mentions(SEPARATE = true, FLOOR_ONLY = false, INCLUSIVE = false).*
}

module bugNewestFirstFloor {
  import mentions(SEPARATE = false, FLOOR_ONLY = true, INCLUSIVE = false).*
}

module bugInclusive {
  import mentions(SEPARATE = false, FLOOR_ONLY = false, INCLUSIVE = true).*
}
