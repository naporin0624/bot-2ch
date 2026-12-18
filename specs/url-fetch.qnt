// -*- mode: Bluespec; -*-
/**
 * upload_attachment({ url }) fetching (design spec §5; apps/web/src/server/services/attachment/url-fetch.ts).
 *
 * The server fetches a user-supplied URL, so every URL it requests must pass the SSRF guard: https on the default
 * port, a host that resolves only to public addresses. Redirects are followed by hand (`redirect: 'manual'`): each
 * Location goes back through the guard, and the chain stops after MAX_HOPS redirects. A response is kept only when
 * its declared length fits the cap (a longer body is cut while streaming; that is not modelled here).
 * MAX_HOPS stands for MAX_REDIRECTS (3 in url-fetch.ts; 2 here keeps random runs short).
 * URLs are abstract ids; the guard's verdict at check time is Safe (public answers only), Unsafe (the URL rules or a
 * private address) or Unresolved (no DNS answer). Only Safe goes on to a request; the other two fail apart, so the
 * caller can tell a refused URL from a name that did not resolve.
 * Not modelled: DNS rebinding between the check and the fetch (Workers egress does not reach private networks).
 *
 * Mirrors url-fetch.ts 1:1:
 *   Fetch variants                     <-> UrlFetch (checking / fetching / fetched / failed)
 *   checked(verdict) / responded       <-> transition() cases checked (safe / unsafe / unresolved) / responded (ok, redirect, error)
 *   check / request                    <-> the driver running fx(checking) = check and fx(fetching) = request
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/url-fetch.qnt
 *   mise exec -- quint run specs/url-fetch.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 20            # holds
 *   mise exec -- quint run specs/url-fetch.qnt --main=bugTrustRedirect --invariant=requestsOnlySafe --max-samples 10000         # violated (bug instance)
 *   mise exec -- quint run specs/url-fetch.qnt --main=correct --invariant=neverRedirected --max-samples 10000                   # violated by design (witness)
 *   mise exec -- quint run specs/url-fetch.qnt --main=correct --invariant=neverFetched --max-samples 10000                      # violated by design (witness)
 *   mise exec -- quint run specs/url-fetch.qnt --main=correct --invariant=neverTooManyHops --max-samples 10000                  # violated by design (witness)
 *   mise exec -- quint run specs/url-fetch.qnt --main=correct --invariant=neverUnresolved --max-samples 10000                   # violated by design (witness)
 */
module urlFetch {
  /** false models following a Location straight to the next request, without the guard. */
  const RECHECK_REDIRECTS: bool

  type Failure = Unsafe | Unresolved | TooManyHops | TooLarge | FetchError
  type Verdict = Safe | Refused | NoAnswer
  type Fetch = Idle | Checking({ url: int, hops: int }) | Fetching({ url: int, hops: int }) | Fetched(int) | Failed(Failure)
  type Response = Ok({ fits: bool }) | Redirect(int) | Error

  pure val URLS = Set(1, 2, 3, 4)
  pure val SAFE = Set(1, 2)
  /** Names with no DNS answer; the rest of URLS is refused by the guard. */
  pure val UNRESOLVED = Set(4)
  pure val MAX_HOPS = 2

  var st: Fetch
  /** Ghost: every URL the server requested. */
  var requested: Set[int]
  /** Ghost: the redirects followed so far. */
  var hopsSeen: int
  /** Ghost: whether a chain ever hit the hop limit. */
  var hitLimit: bool

  // --- transition() ---
  pure def transitionChecked(s: Fetch, v: Verdict): Fetch = match s {
    | Checking(c) => match v {
      | Safe => Fetching(c)
      | Refused => Failed(Unsafe)
      | NoAnswer => Failed(Unresolved)
    }
    | _ => s
  }

  pure def verdictOf(u: int): Verdict = if (SAFE.contains(u)) Safe else if (UNRESOLVED.contains(u)) NoAnswer else Refused

  pure def transitionResponded(s: Fetch, r: Response): Fetch = match s {
    | Fetching(f) => match r {
      | Ok(o) => if (o.fits) Fetched(f.url) else Failed(TooLarge)
      | Redirect(u) =>
        if (f.hops >= MAX_HOPS) Failed(TooManyHops)
        else if (RECHECK_REDIRECTS) Checking({ url: u, hops: f.hops + 1 })
        else Fetching({ url: u, hops: f.hops + 1 })
      | Error => Failed(FetchError)
    }
    | _ => s
  }

  action init = all { st' = Idle, requested' = Set(), hopsSeen' = 0, hitLimit' = false }

  /** upload_attachment({ url }) starts a chain. */
  action start = all {
    st == Idle,
    nondet u = URLS.oneOf()
    st' = Checking({ url: u, hops: 0 }),
    requested' = requested, hopsSeen' = hopsSeen, hitLimit' = hitLimit,
  }

  /** fx(checking) = check: the guard's verdict. */
  action check = all {
    match st { | Checking(_) => true | _ => false },
    val c = match st { | Checking(x) => x | _ => { url: 0, hops: 0 } }
    st' = transitionChecked(st, verdictOf(c.url)),
    requested' = requested, hopsSeen' = hopsSeen, hitLimit' = hitLimit,
  }

  /** fx(fetching) = request; the origin answers anything. */
  action request = all {
    match st { | Fetching(_) => true | _ => false },
    val f = match st { | Fetching(x) => x | _ => { url: 0, hops: 0 } }
    nondet r = Set(Ok({ fits: true }), Ok({ fits: false }), Error).union(URLS.map(u => Redirect(u))).oneOf()
    val nextState = transitionResponded(st, r)
    all {
      st' = nextState,
      requested' = requested.union(Set(f.url)),
      hopsSeen' = match nextState { | Checking(c) => c.hops | Fetching(c) => c.hops | _ => hopsSeen },
      hitLimit' = (hitLimit or nextState == Failed(TooManyHops)),
    }
  }

  /** A finished chain; the next upload starts over. */
  action reset = all {
    match st { | Fetched(_) => true | Failed(_) => true | _ => false },
    st' = Idle, requested' = requested, hopsSeen' = 0, hitLimit' = hitLimit,
  }

  action step = any { start, check, request, reset }

  // --- invariants ---
  /** The server only requests URLs the guard accepted. */
  val requestsOnlySafe = requested.forall(u => SAFE.contains(u))
  /** A chain never follows more than MAX_HOPS redirects. */
  val hopsBounded = hopsSeen <= MAX_HOPS
  /** A kept response came from a checked URL. */
  val fetchedIsSafe = match st { | Fetched(u) => SAFE.contains(u) | _ => true }
  val safety = requestsOnlySafe and hopsBounded and fetchedIsSafe

  // --- reachability witnesses (violated by design) ---
  val neverRedirected = hopsSeen == 0
  val neverFetched = match st { | Fetched(_) => false | _ => true }
  val neverTooManyHops = not(hitLimit)
  val neverUnresolved = st != Failed(Unresolved)
}

module correct {
  import urlFetch(RECHECK_REDIRECTS = true).*
}

module bugTrustRedirect {
  import urlFetch(RECHECK_REDIRECTS = false).*
}
