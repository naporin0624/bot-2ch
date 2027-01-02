// -*- mode: Bluespec; -*-
/**
 * A search by relevance that stops after a fixed number of candidates (plan docs/superpowers/plans/2026-12-24-search-bounds.md).
 *
 * One search walks at most SCAN candidates from its ceiling down, ranks the newest WINDOW hits among them, and hands out
 * the ranking in pages of LIMIT. It stops at the first candidate left, or below the oldest hit of a full window.
 * `next_cursor` keeps the seq of that place, and the later pages rank only what is above it. Every page says the time of
 * it (`searched_from`): once `next_cursor` runs out, the client passes that as `to_time`, and the older posts get a
 * ranking of their own. Two posts may share a time, so a hit beside the stop may come again in the older ranking.
 * stopped-search.qnt covers `new` and `old`; keyset-paging.qnt the ceiling and posts written while paging.
 *
 * Reader automaton:
 *   Reader <-> Idle | Ranking({ ceiling, bottom, after }) | Done
 *   transition(Open | Paged | Ended)   fx(Ranking(r)) = page(r)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/stopped-ranking.qnt
 *   mise exec -- quint run specs/stopped-ranking.qnt --main=correctRanking --invariant=safety --max-samples 20000 --max-steps 20       # holds
 *   mise exec -- quint run specs/stopped-ranking.qnt --main=bugLooseBottom --invariant=hitsSeen --max-samples 50000 --max-steps 20     # violated (bug instance)
 *   mise exec -- quint run specs/stopped-ranking.qnt --main=bugSilentRanking --invariant=hitsSeen --max-samples 5000 --max-steps 20    # violated (bug instance)
 *   mise exec -- quint run specs/stopped-ranking.qnt --main=bugSilentWindow --invariant=hitsSeen --max-samples 5000 --max-steps 20     # violated (bug instance)
 *   mise exec -- quint run specs/stopped-ranking.qnt --main=bugBottomByTime --invariant=rankingWhole --max-samples 5000 --max-steps 20 # violated (bug instance)
 *   mise exec -- quint run specs/stopped-ranking.qnt --main=correctRanking --invariant=neverPagedThenOlder --max-samples 20000 --max-steps 20 # violated by design (witness)
 */
module stoppedRanking {
  /** false models a cursor that keeps the ceiling only: a delete lets the later pages walk further down. */
  const KEEPS_BOTTOM: bool
  /** false models a walk that ends at its bound without a word. */
  const SAYS_SO: bool
  /** false models a window that fills up without a word. */
  const SAYS_FULL: bool
  /** false models a cursor that keeps the time of the stop, which drops the hits that share it. */
  const BOTTOM_BY_SEQ: bool

  type Rank = { ceiling: int, bottom: int, after: int }
  type Reader = Idle | Ranking(Rank) | Done
  type Event = Open | Paged({ last: int, bottom: int }) | Ended(int)

  pure val LIMIT = 1
  pure val SCAN = 4
  pure val WINDOW = 3
  pure val LAST = 10
  pure val NONE = 0

  /** The score of each candidate; its seq breaks a tie (`rankOf` puts both in one number). */
  var candidates: Set[int]
  var hits: Set[int]
  var scores: int -> int
  var reader: Reader
  /** Ghosts: hits returned; those of this ranking; whether one of them came twice; what the first page of the ranking ranked; whether its pages left any of that out; hits there at the first page; whether a page had more to come; whether an older search began. */
  var seen: Set[int]
  var ranked: Set[int]
  var repeated: bool
  var planned: Set[int]
  var dropped: bool
  var start: Set[int]
  var paged: bool
  var older: bool

  pure def newest(s: Set[int], n: int): Set[int] = s.filter(k => s.filter(j => j > k).size() < n)
  pure def top(s: Set[int]): int = s.fold(NONE, (best, k) => if (k > best) k else best)
  /** Two neighbours share a time: 1 and 2, 3 and 4, … */
  pure def timeOf(k: int): int = (k + 1) / 2
  pure def lowest(s: Set[int]): int = s.fold(LAST + 1, (best, k) => if (k < best) k else best)
  pure def rankOf(ss: int -> int, k: int): int = ss.get(k) * 100 + k

  // --- the server ---
  pure def driverOf(cs: Set[int], r: Rank): Set[int] = cs.filter(k => k <= r.ceiling and k >= r.bottom)
  pure def matchesOf(cs: Set[int], hs: Set[int], r: Rank): Set[int] = newest(newest(driverOf(cs, r), SCAN).intersect(hs), WINDOW)
  /** The first place left: below a full window, else the first candidate past the bound. */
  pure def leftOf(cs: Set[int], hs: Set[int], r: Rank): int = {
    val driver = driverOf(cs, r)
    val matches = matchesOf(cs, hs, r)
    if (matches.size() < WINDOW) top(driver.exclude(newest(driver, SCAN)))
    else if (SAYS_FULL) lowest(matches) - 1
    else NONE
  }
  /** Where the later pages start, for a stop. */
  pure def bottomOf(stop: int): int = if (BOTTOM_BY_SEQ) stop + 1 else 2 * timeOf(stop) + 1

  // --- transition() ---
  pure def transition(r: Reader, e: Event): Reader = match e {
    | Open => match r { | Idle => Ranking({ ceiling: LAST, bottom: 1, after: NONE }) | _ => r }
    | Paged(p) => match r { | Ranking(rank) => Ranking({ ceiling: rank.ceiling, bottom: p.bottom, after: p.last }) | _ => r }
    // to_time is the time of the stop plus one: what shares it comes too.
    | Ended(bottom) => if (bottom <= 1 or not(SAYS_SO)) Done else Ranking({ ceiling: 2 * timeOf(bottom - 1), bottom: 1, after: NONE })
  }

  action init = {
    nondet hs = 1.to(LAST).powerset().oneOf()
    nondet ss = 1.to(LAST).setOfMaps(1.to(3)).oneOf()
    all {
      candidates' = 1.to(LAST), hits' = hs, scores' = ss, reader' = Idle,
      seen' = Set(), ranked' = Set(), repeated' = false, planned' = Set(), dropped' = false, start' = Set(), paged' = false, older' = false,
    }
  }

  action open = all {
    reader == Idle,
    reader' = transition(reader, Open),
    start' = hits,
    candidates' = candidates, hits' = hits, scores' = scores, seen' = seen, ranked' = ranked, repeated' = repeated, planned' = planned, dropped' = dropped, paged' = paged, older' = older,
  }

  action page = all {
    match reader { | Ranking(_) => true | _ => false },
    val r = match reader { | Ranking(rank) => rank | _ => { ceiling: 0, bottom: 1, after: NONE } }
    val matches = matchesOf(candidates, hits, r)
    val left = matches.filter(k => r.after == NONE or rankOf(scores, k) < r.after)
    val shown = left.filter(k => left.filter(j => rankOf(scores, j) > rankOf(scores, k)).size() < LIMIT)
    val stop = leftOf(candidates, hits, r)
    val bottom = if (r.bottom > 1 or stop == NONE) r.bottom else bottomOf(stop)
    val more = left.size() > LIMIT
    val plan = if (r.after == NONE) matches else planned
    val last = shown.fold(NONE, (acc, k) => rankOf(scores, k))
    val goesOn = if (more) transition(reader, Paged({ last: last, bottom: if (KEEPS_BOTTOM) bottom else r.bottom })) else transition(reader, Ended(bottom))
    all {
      reader' = goesOn,
      seen' = seen.union(shown),
      ranked' = if (more) ranked.union(shown) else Set(),
      repeated' = (repeated or ranked.intersect(shown).size() > 0),
      planned' = plan,
      dropped' = (dropped or (not(more) and not(plan.subseteq(ranked.union(shown))))),
      paged' = (paged or more),
      older' = (older or (not(more) and goesOn != Done)),
      candidates' = candidates, hits' = hits, scores' = scores, start' = start,
    }
  }

  action remove = all {
    candidates.size() > 1,
    nondet k = candidates.oneOf()
    all {
      candidates' = candidates.exclude(Set(k)),
      hits' = hits.exclude(Set(k)),
      start' = start.exclude(Set(k)),
      planned' = planned.exclude(Set(k)),
    },
    scores' = scores, reader' = reader, seen' = seen, ranked' = ranked, repeated' = repeated, dropped' = dropped, paged' = paged, older' = older,
  }

  action step = any { open, page, page, remove }

  // --- invariants ---
  /** The pages of one ranking repeat nothing. */
  val noDuplicates = not(repeated)
  /** At the end, every hit of the first page that still exists was returned. */
  val hitsSeen = reader != Done or start.subseteq(seen)
  /** The pages of a ranking return what one large page would have. */
  val rankingWhole = not(dropped)
  val safety = noDuplicates and hitsSeen and rankingWhole

  // --- reachability witness (violated by design) ---
  val neverPagedThenOlder = not(reader == Done and paged and older)
}

module correctRanking {
  import stoppedRanking(KEEPS_BOTTOM = true, SAYS_SO = true, SAYS_FULL = true, BOTTOM_BY_SEQ = true).*
}

module bugLooseBottom {
  import stoppedRanking(KEEPS_BOTTOM = false, SAYS_SO = true, SAYS_FULL = true, BOTTOM_BY_SEQ = true).*
}

module bugSilentRanking {
  import stoppedRanking(KEEPS_BOTTOM = true, SAYS_SO = false, SAYS_FULL = true, BOTTOM_BY_SEQ = true).*
}

module bugSilentWindow {
  import stoppedRanking(KEEPS_BOTTOM = true, SAYS_SO = true, SAYS_FULL = false, BOTTOM_BY_SEQ = true).*
}

module bugBottomByTime {
  import stoppedRanking(KEEPS_BOTTOM = true, SAYS_SO = true, SAYS_FULL = true, BOTTOM_BY_SEQ = false).*
}
