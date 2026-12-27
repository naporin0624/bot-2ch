// -*- mode: Bluespec; -*-
/**
 * Paging a search that shows near-identical posts as one hit (plan docs/superpowers/plans/2026-12-27-similar-hits.md).
 *
 * Posts are ranked by id; `kindOf` says which ones are alike. A page shows the first post of a kind as a hit and names
 * the others in `nos`. Two ways to page (services/search/candidates.ts and keyword.ts):
 *   CARRIED = true   semantic / hybrid: the cursor carries every candidate left; the page folds all of them and shows LIMIT kinds
 *   CARRIED = false  keyword: the page folds the LIMIT rows it cut, and the cursor stands after the last of those rows
 * Posts can be deleted between pages. New posts never join (keyset-paging.qnt covers the order and the ceiling).
 *
 * Reader automaton:
 *   Reader <-> Reading(rest) | Done
 *   transition(Answered(rest))   fx(Reading(rest)) = call(rest)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/similar-hits.qnt
 *   mise exec -- quint run specs/similar-hits.qnt --main=correctCarried --invariant=carriedSafety --max-samples 5000 --max-steps 14   # holds
 *   mise exec -- quint run specs/similar-hits.qnt --main=correctKeyset --invariant=safety --max-samples 5000 --max-steps 14           # holds
 *   mise exec -- quint run specs/similar-hits.qnt --main=bugCarriedAfterHit --invariant=onceEach --max-samples 5000 --max-steps 14    # violated (bug instance)
 *   mise exec -- quint run specs/similar-hits.qnt --main=bugKeysetAfterHit --invariant=onceEach --max-samples 5000 --max-steps 14     # violated (bug instance)
 *   mise exec -- quint run specs/similar-hits.qnt --main=bugCappedNos --invariant=allSeen --max-samples 5000 --max-steps 14           # violated (bug instance)
 *   mise exec -- quint run specs/similar-hits.qnt --main=correctKeyset --invariant=kindOnce --max-samples 5000 --max-steps 14         # violated by design (witness)
 *   mise exec -- quint run specs/similar-hits.qnt --main=correctCarried --invariant=neverFoldedAfterDelete --max-samples 5000 --max-steps 14 # violated by design (witness)
 */
module similarHits {
  const CARRIED: bool
  /** true models a cursor that stands after the last hit shown, whatever was folded into it. */
  const AFTER_HIT: bool
  /** true models an answer that names one alike post at most, and drops the others. */
  const CAPPED: bool

  type Reader = Reading(List[int]) | Done
  type Event = Answered(List[int])

  pure val LIMIT = 2
  pure val POSTS = 1.to(7)

  var kindOf: int -> int
  var removed: Set[int]
  var reader: Reader
  /** Ghosts: posts named so far, as a hit or in `nos`; the kinds of the hits; whether the last call made the rest shorter; whether a page folded after a delete. */
  var seen: List[int]
  var hitKinds: List[int]
  var advanced: bool
  var foldedAfterDelete: bool

  // --- the server ---
  pure def has(l: List[int], x: int): bool = l.foldl(false, (hit, y) => hit or x == y)
  pure def kept(l: List[int], p: int => bool): List[int] = l.foldl(List(), (out, x) => if (p(x)) out.append(x) else out)
  pure def firstN(l: List[int], n: int): List[int] = if (l.length() > n) l.slice(0, n) else l
  /** The first post of each kind, in order. */
  pure def firsts(l: List[int], kinds: int -> int): List[int] =
    l.foldl(List(), (out, x) => if (has(out.foldl(List(), (ks, y) => ks.append(kinds.get(y))), kinds.get(x))) out else out.append(x))
  pure def afterPost(l: List[int], at: int): List[int] = kept(l, x => x > at)

  /** One answer over the live posts left: the hits, the posts named in `nos`, and what the cursor leaves for later. */
  pure def answer(live: List[int], kinds: int -> int): { hits: List[int], nos: List[int], rest: List[int] } =
    val rows = if (CARRIED) live else firstN(live, LIMIT)
    val hits = firstN(firsts(rows, kinds), LIMIT)
    val shown = hits.foldl(Set(), (ks, x) => ks.union(Set(kinds.get(x))))
    val others = kept(rows, x => shown.contains(kinds.get(x)) and not(has(hits, x)))
    val rest = if (AFTER_HIT) (if (hits.length() == 0) List() else afterPost(live, hits[hits.length() - 1]))
      else if (CARRIED) kept(live, x => not(shown.contains(kinds.get(x))))
      else kept(live, x => not(has(rows, x)))
    { hits: hits, nos: if (CAPPED) firstN(others, 1) else others, rest: rest }

  // --- transition() / fx() ---
  pure def transition(r: Reader, e: Event): Reader = match r {
    | Reading(_) => match e { | Answered(rest) => if (rest.length() == 0) Done else Reading(rest) }
    | Done => r
  }
  pure def restOf(r: Reader): List[int] = match r { | Reading(rest) => rest | Done => List() }

  action init = all {
    nondet kinds = POSTS.setOfMaps(1.to(3)).oneOf()
    kindOf' = kinds,
    removed' = Set(),
    reader' = Reading(List(1, 2, 3, 4, 5, 6, 7)),
    seen' = List(), hitKinds' = List(), advanced' = true, foldedAfterDelete' = false,
  }

  /** The driver runs fx: ask for the page, then dispatch Answered. */
  action call = all {
    reader != Done,
    val asked = restOf(reader)
    val page = answer(kept(asked, x => not(removed.contains(x))), kindOf)
    all {
      reader' = transition(reader, Answered(page.rest)),
      seen' = seen.concat(page.hits).concat(page.nos),
      hitKinds' = page.hits.foldl(hitKinds, (ks, x) => ks.append(kindOf.get(x))),
      advanced' = page.rest.length() < asked.length(),
      foldedAfterDelete' = (foldedAfterDelete or (removed != Set() and page.nos.length() > 0)),
    },
    kindOf' = kindOf, removed' = removed,
  }

  action remove = all {
    nondet x = POSTS.oneOf()
    removed' = removed.union(Set(x)),
    kindOf' = kindOf, reader' = reader, seen' = seen, hitKinds' = hitKinds, advanced' = advanced, foldedAfterDelete' = foldedAfterDelete,
  }

  action step = any { call, remove }

  // --- invariants ---
  def distinct(l: List[int]): bool = l.length() == l.foldl(Set(), (s, x) => s.union(Set(x))).size()
  /** No post is named twice, as a hit or in `nos`. */
  val onceEach = distinct(seen)
  /** Once done, every post that was not deleted has been named. */
  val allSeen = reader != Done or POSTS.exclude(removed).forall(x => has(seen, x))
  val callsAdvance = advanced
  val safety = onceEach and allSeen and callsAdvance
  /** No kind comes back on a later page. */
  val kindOnce = distinct(hitKinds)
  val carriedSafety = safety and kindOnce

  // --- reachability witness (violated by design) ---
  val neverFoldedAfterDelete = not(foldedAfterDelete)
}

module correctCarried {
  import similarHits(CARRIED = true, AFTER_HIT = false, CAPPED = false).*
}

module correctKeyset {
  import similarHits(CARRIED = false, AFTER_HIT = false, CAPPED = false).*
}

module bugCarriedAfterHit {
  import similarHits(CARRIED = true, AFTER_HIT = true, CAPPED = false).*
}

module bugKeysetAfterHit {
  import similarHits(CARRIED = false, AFTER_HIT = true, CAPPED = false).*
}

module bugCappedNos {
  import similarHits(CARRIED = true, AFTER_HIT = false, CAPPED = true).*
}
