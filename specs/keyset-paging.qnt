// -*- mode: Bluespec; -*-
/**
 * Keyset paging under concurrent inserts (plan docs/superpowers/plans/2026-12-19-order-limit.md).
 *
 * One reader pages a list with a cursor while writers insert rows between (and during) pages. It is the protocol behind
 * list_boards / list_threads (`p2_` cursor), read_thread `before_no` / `after_no`, search `s1_` cursors and latest_posts
 * `l1_` cursors (seq, newest first: the correctDesc instance; domain latest-cursor.ts `latestPage`):
 * the server reads `limit + 1` rows strictly beyond the cursor in the chosen direction, returns `limit`, and hands back
 * the key of the last row it returned when the extra row exists (services/page.ts `pageOf`, the repositories' row-value
 * predicate `(key, id) < (?, ?)` / `>`). Keys are unique (the id breaks ties: the model's int key stands for the (key, id) pair) and do not change:
 *   - seq / post no: a new row gets a key above every existing one (INSERT_ANYWHERE = false)
 *   - created_at: usually above, but clock skew and equal timestamps can put a new (created_at, id) anywhere, and
 *     the search relevance score is document-intrinsic, so a new row can land anywhere (INSERT_ANYWHERE = true)
 * Rows can also be deleted while the reader pages (`remove`): a deleted row need not be returned, every other row
 * of the first page's snapshot must be. Bump / activity keys do move; MUTABLE_KEY models that and shows the
 * guarantee that is lost.
 *
 * Search relevance ranks only the RELEVANCE_WINDOW newest matches up to the ceiling seq its first page fixed (the
 * cursor carries it), so later inserts never join and the window only grows into older rows as rows are deleted
 * (WINDOW / CEILING; ids stand for seq). Without the ceiling the window slides up under inserts and rows of the first
 * page's window drop out before they are returned (bugSlidingWindow).
 *
 * Reader automaton (mirrors the client loop; the server is stateless):
 *   Reader  <-> Idle | Paging(cursor) | Done
 *   transition(Open | PageLoaded{more, next})   fx(Paging(c)) = fetch(c)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/keyset-paging.qnt
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctDesc --invariant=safety --max-samples 5000 --max-steps 14             # holds
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctAsc --invariant=safety --max-samples 5000 --max-steps 14              # holds
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctRelevance --invariant=safety --max-samples 5000 --max-steps 14        # holds
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctAscAnywhere --invariant=safety --max-samples 5000 --max-steps 14      # holds
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctRelevanceWindow --invariant=safety --max-samples 5000 --max-steps 14  # holds
 *   mise exec -- quint run specs/keyset-paging.qnt --main=bugSlidingWindow --invariant=initialRowsSeen --max-samples 5000 --max-steps 14 # violated (bug instance)
 *   mise exec -- quint run specs/keyset-paging.qnt --main=bugOffset --invariant=noDuplicates --max-samples 5000 --max-steps 14         # violated (bug instance)
 *   mise exec -- quint run specs/keyset-paging.qnt --main=bugInclusive --invariant=noDuplicates --max-samples 5000 --max-steps 14      # violated (bug instance)
 *   mise exec -- quint run specs/keyset-paging.qnt --main=bugMutableKey --invariant=initialRowsSeen --max-samples 5000 --max-steps 14  # violated (bug instance)
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctRelevance --invariant=neverDone --max-samples 5000 --max-steps 14      # violated by design (witness)
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctRelevance --invariant=neverInsertWhilePaging --max-samples 5000 --max-steps 14 # violated by design (witness)
 *   mise exec -- quint run specs/keyset-paging.qnt --main=correctDesc --invariant=neverRemovedWhilePaging --max-samples 5000 --max-steps 14 # violated by design (witness)
 */
module keysetPaging {
  /** true: the reader walks keys downwards (newest / highest score first). */
  const DESC: bool
  /** true: a new row may take any free key (relevance); false: above every key (seq, post no, created_at). */
  const INSERT_ANYWHERE: bool
  /** true models a cursor that counts rows already returned (OFFSET). */
  const OFFSET: bool
  /** true models `<=` / `>=` instead of a strict comparison against the cursor key. */
  const INCLUSIVE: bool
  /** true lets a writer move an existing row's key to the top (a bump). */
  const MUTABLE_KEY: bool
  /** > 0: rank only the WINDOW newest rows (by id = seq), as search relevance does; 0: every row. */
  const WINDOW: int
  /** true: the window stays at or below the newest id of the first page (the cursor's ceiling). */
  const CEILING: bool

  type Cursor = Begin | At(int)
  type Reader = Idle | Paging(Cursor) | Done
  type Event = Open | PageLoaded({ more: bool, next: int })

  pure val LIMIT = 2
  pure val MAX_KEY = 60
  pure val NONE = -1

  /** Row id -> key. */
  var keyOf: int -> int
  var reader: Reader
  /** Ghosts: ids returned so far (in order) with their keys at the time, ids present at the first page, inserts made while paging. */
  var seen: List[int]
  var seenKeys: List[int]
  var start: Set[int]
  var insertedWhilePaging: bool
  /** Ghosts: ids deleted so far; the next free id (ids are never reused). */
  var removed: Set[int]
  var nextID: int
  /** The newest id when the reader opened (the relevance cursor's ceiling). */
  var ceiling: int

  // --- ordering helpers ---
  pure def before(a: int, b: int): bool = if (DESC) a > b else a < b
  pure def extreme(s: Set[int]): int = s.fold(NONE, (best, k) => if (best == NONE or before(k, best)) k else best)
  /** The first n keys of s in reading order. */
  pure def takeN(s: Set[int], n: int): List[int] =
    range(0, n).foldl({ out: List(), rest: s }, (acc, _) =>
      if (acc.rest == Set()) acc else { val k = extreme(acc.rest) { out: acc.out.append(k), rest: acc.rest.exclude(Set(k)) } }
    ).out
  pure def beyond(ks: Set[int], at: int): Set[int] =
    ks.filter(k => if (INCLUSIVE) (k == at or before(at, k)) else before(at, k))

  // --- transition() / fx() ---
  pure def transition(r: Reader, e: Event): Reader = match r {
    | Idle => match e { | Open => Paging(Begin) | PageLoaded(_) => r }
    | Paging(_) => match e { | Open => r | PageLoaded(p) => if (p.more) Paging(At(p.next)) else Done }
    | Done => r
  }
  /** The fetch fx(state) asks for, if any. */
  pure def fetchOf(r: Reader): Set[Cursor] = match r { | Paging(c) => Set(c) | Idle => Set() | Done => Set() }

  def keysIn(m: int -> int): Set[int] = m.keys().map(i => m.get(i))
  def idOf(m: int -> int, k: int): int = m.keys().fold(NONE, (found, i) => if (m.get(i) == k) i else found)

  /** The server's answer: up to LIMIT + 1 rows beyond the cursor, the first LIMIT returned. */
  /** The ids the server ranks: all, or the WINDOW newest (at or below the ceiling when CEILING). */
  def rankedIDs(m: int -> int, top: int): Set[int] =
    val candidates = m.keys().filter(i => not(CEILING) or i <= top)
    if (WINDOW == 0) candidates else candidates.filter(i => candidates.filter(j => j > i).size() < WINDOW)

  def answer(c: Cursor): { items: List[int], more: bool, next: int } =
    val present = rankedIDs(keyOf, ceiling).map(i => keyOf.get(i))
    val window = if (OFFSET) {
      val offset = match c { | Begin => 0 | At(n) => n }
      val ordered = takeN(present, present.size())
      val n = ordered.length()
      ordered.slice(if (offset > n) n else offset, if (offset + LIMIT + 1 > n) n else offset + LIMIT + 1)
    } else match c { | Begin => takeN(present, LIMIT + 1) | At(k) => takeN(beyond(present, k), LIMIT + 1) }
    val items = if (window.length() > LIMIT) window.slice(0, LIMIT) else window
    val offsetBefore = match c { | Begin => 0 | At(n) => n }
    {
      items: items,
      more: window.length() > LIMIT,
      next: if (OFFSET) offsetBefore + items.length() else (if (items.length() == 0) NONE else items[items.length() - 1]),
    }

  action init = all {
    keyOf' = Map(1 -> 10, 2 -> 20, 3 -> 30, 4 -> 40, 5 -> 50),
    reader' = Idle,
    seen' = List(), seenKeys' = List(), start' = Set(), insertedWhilePaging' = false,
    removed' = Set(), nextID' = 6, ceiling' = 0,
  }

  action open = all {
    reader == Idle,
    reader' = transition(reader, Open),
    start' = rankedIDs(keyOf, nextID - 1),
    ceiling' = nextID - 1,
    keyOf' = keyOf, seen' = seen, seenKeys' = seenKeys, insertedWhilePaging' = insertedWhilePaging,
    removed' = removed, nextID' = nextID,
  }

  /** The driver runs fx: fetch the page at the cursor, then dispatch PageLoaded. */
  action readPage = all {
    fetchOf(reader) != Set(),
    nondet c = fetchOf(reader).oneOf()
    val a = answer(c)
    all {
      reader' = transition(reader, PageLoaded({ more: a.more, next: a.next })),
      seen' = seen.concat(a.items.foldl(List(), (out, k) => out.append(idOf(keyOf, k)))),
      seenKeys' = seenKeys.concat(a.items),
      keyOf' = keyOf, start' = start, insertedWhilePaging' = insertedWhilePaging,
    },
    removed' = removed, nextID' = nextID, ceiling' = ceiling,
  }

  action insert = all {
    nextID < 9,
    val used = keysIn(keyOf)
    val top = used.fold(0, (m, k) => if (k > m) k else m)
    val free = if (INSERT_ANYWHERE) 1.to(MAX_KEY).exclude(used) else Set(top + 1, top + 2)
    nondet k = free.oneOf()
    all {
      keyOf' = keyOf.put(nextID, k),
      insertedWhilePaging' = (insertedWhilePaging or reader != Idle),
      reader' = reader, seen' = seen, seenKeys' = seenKeys, start' = start,
    },
    nextID' = nextID + 1, removed' = removed, ceiling' = ceiling,
  }

  /** A row is deleted (a moderation delete, or a soft delete the live filter hides). */
  action remove = all {
    keyOf.keys().size() > 1,
    nondet i = keyOf.keys().oneOf()
    all {
      keyOf' = keyOf.keys().exclude(Set(i)).mapBy(j => keyOf.get(j)),
      removed' = removed.union(Set(i)),
    },
    reader' = reader, seen' = seen, seenKeys' = seenKeys, start' = start, insertedWhilePaging' = insertedWhilePaging, nextID' = nextID, ceiling' = ceiling,
  }

  /** A bump moves a row to the front of a desc reading (the highest key). */
  action bump = all {
    MUTABLE_KEY,
    nondet i = keyOf.keys().oneOf()
    val top = keysIn(keyOf).fold(0, (m, k) => if (k > m) k else m)
    all {
      keyOf' = keyOf.set(i, top + 1),
      reader' = reader, seen' = seen, seenKeys' = seenKeys, start' = start, insertedWhilePaging' = insertedWhilePaging,
    },
    removed' = removed, nextID' = nextID, ceiling' = ceiling,
  }

  action step = any { open, readPage, insert, bump, remove }

  // --- invariants ---
  def distinct(l: List[int]): bool = l.length() == l.foldl(Set(), (s, x) => s.union(Set(x))).size()
  /** No row is returned twice. */
  val noDuplicates = distinct(seen)
  /** Once done, every row the first page ranked (all rows, or its window) that was not deleted has been returned. */
  val initialRowsSeen = reader != Done or start.exclude(removed).forall(i => seen.foldl(false, (hit, x) => hit or x == i))
  /** Pages follow the order: each returned key comes strictly after the previous one. */
  val pagesFollowOrder = seenKeys.indices().exclude(Set(0)).forall(j => before(seenKeys[j - 1], seenKeys[j]))
  val safety = noDuplicates and initialRowsSeen and pagesFollowOrder

  // --- reachability witnesses (violated by design) ---
  val neverDone = reader != Done
  val neverInsertWhilePaging = not(insertedWhilePaging)
  val neverRemovedWhilePaging = not(reader != Idle and start.exists(i => removed.contains(i)))
}

module correctDesc {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = false, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 0, CEILING = false).*
}

module correctAsc {
  import keysetPaging(DESC = false, INSERT_ANYWHERE = false, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 0, CEILING = false).*
}

module correctRelevance {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = true, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 0, CEILING = false).*
}

module correctAscAnywhere {
  import keysetPaging(DESC = false, INSERT_ANYWHERE = true, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 0, CEILING = false).*
}

module bugOffset {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = false, OFFSET = true, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 0, CEILING = false).*
}

module bugInclusive {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = false, OFFSET = false, INCLUSIVE = true, MUTABLE_KEY = false, WINDOW = 0, CEILING = false).*
}

module bugMutableKey {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = false, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = true, WINDOW = 0, CEILING = false).*
}

module correctRelevanceWindow {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = true, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 3, CEILING = true).*
}

module bugSlidingWindow {
  import keysetPaging(DESC = true, INSERT_ANYWHERE = true, OFFSET = false, INCLUSIVE = false, MUTABLE_KEY = false, WINDOW = 3, CEILING = false).*
}
