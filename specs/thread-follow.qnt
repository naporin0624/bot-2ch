// -*- mode: Bluespec; -*-
/**
 * Thread view: follow the newest post or show a "新着 N 件" badge (design spec §9).
 *
 * One reader of one thread. New posts are appended at the end; when the reader is at the end the view follows
 * them (scrolls to the end), otherwise a badge counts posts after `seenNo`. The driver measures the distance
 * to the end on every `scroll` event (`atBottom` / `leftBottom`); appended content produces no scroll event.
 * A smooth scroll moves in steps: each step is a scroll event short of the end until it lands, measured on the
 * sentinel it aims at, so landing is always `atBottom`. Our scrolls only go down and appended posts fire no scroll
 * event, so a scroll event that moved the page up is the reader (wheel, keys, scrollbar, a `#res-N` jump): the
 * driver dispatches `userScrolled` then `leftBottom` from that one event, so nothing falls between them
 * (userScrollUp is atomic). userScrollToEnd is the reader scrolling back down to the end. The browser cancels a
 * smooth scroll when the reader scrolls. The page can also grow under a reader at the end without any scroll
 * event ("続きを読む", a resize): the driver measures again on every size change of the list (ResizeObserver),
 * which is a `leftBottom` while no scroll of ours runs (contentGrows).
 *
 * Focus (design spec §9, a11y): a control the reader pressed that disappears must not drop focus to <body>.
 * The badge goes away when pressed, so focus moves to the newest post; "前のレスを読む" goes away after the last
 * older page, so focus moves to the first post. Focus moves only then: never on arriving posts, never while the
 * button is still there. The older page is in the DOM only after React commits, so the view dispatches
 * olderShown from a layout effect (olderLoads below), after olderRequested from the press.
 *
 * Mirrors apps/web/src/features/thread/follow.ts 1:1:
 *   Follow variants      <-> FollowState (following{scroll: idle | requested | started} / detached{seenNo})
 *   focus                <-> FollowState.focus (none | awaitingOlder | requested{no}), kept by both variants
 *   transition()         <-> transition(); the `on*` helpers are its cases, onFocus its focus part
 *   fx()                 <-> fx() (following + requested -> scrollToBottom; focus requested -> focusPost)
 *   driverRun            <-> the driver: run fx, dispatch `issued` (a focus effect runs in the same dispatch)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-follow.qnt
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                       # holds
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugLeaveWhileScrolling --invariant=followsWhileNeverUp --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreUserInput --invariant=noYank --max-samples 10000 --max-steps 30                # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugNoMeasureOnGrow --invariant=noYank --max-samples 10000 --max-steps 30               # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverDetached --max-samples 10000 --max-steps 30                    # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverLanded --max-samples 10000 --max-steps 30                      # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverJumpedBack --max-samples 10000 --max-steps 30                  # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusOnArrival --invariant=focusOnlyWhenAsked --max-samples 10000 --max-steps 30      # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusEveryOlderPage --invariant=focusOnlyWhenButtonGone --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverFocusedOlder --max-samples 10000 --max-steps 30                # violated by design (witness)
 */
module threadFollow {
  /** false models a view that detaches on any scroll event short of the end, even its own smooth scroll's. */
  const IGNORE_LEFT_WHILE_SCROLLING: bool
  /** false models a view that keeps its pending scroll when the user scrolls. */
  const USER_INPUT_CANCELS: bool
  /** false models a view that measures only on scroll events, so growth under the reader goes unnoticed. */
  const MEASURE_ON_GROW: bool
  /** true models a view that moves focus to the newest post whenever posts arrive. */
  const FOCUS_ON_ARRIVAL: bool
  /** true models a view that moves focus to the first post after every older page, not only the last. */
  const FOCUS_EVERY_OLDER_PAGE: bool

  type Scroll = Idle | Requested | Started
  type Follow = Following(Scroll) | Detached(int)
  type Focus = FNone | FAwaitingOlder | FRequested(int)
  type Event = AtBottom | LeftBottom(int) | UserScrolled | PostsArrived | Jump(int) | Issued | OlderRequested | OlderShown(bool) | OlderFailed
  /** Where the viewport is: at the end, at the old end after content grew, or scrolled up by the user. */
  type View = AtEnd | Grown | Up

  pure val MAX_POSTS = 6
  pure val OLDER_PAGES = 2

  var follow: Follow
  var lastNo: int
  var view: View
  /** Environment: a smooth scroll the driver started that has not landed or been cancelled. */
  var scrollPending: bool
  /** Ghost: the user scrolled up and has not come back down (or pressed the badge) since. */
  var userUp: bool
  /** Ghost: the user never scrolled up. */
  var neverUp: bool
  /** Ghost: a scroll landed while the user had scrolled up. */
  var yanked: bool
  /** Ghost: a scroll landed at least once / the badge was pressed at least once. */
  var landed: bool
  var jumped: bool
  var focus: Focus
  /** Environment: older pages not loaded yet, and whether one is being fetched. */
  var olderLeft: int
  var olderPending: bool
  /** Ghosts: focus moved without the reader asking / while the older button was still there / to the first post. */
  var focusUnasked: bool
  var focusWithButton: bool
  var focusedOlder: bool

  // --- transition() ---
  pure def onFollowing(s: Scroll, e: Event): Follow = match e {
    | AtBottom => if (s == Started) Following(Idle) else Following(s)
    | LeftBottom(no) => if (s == Idle or not(IGNORE_LEFT_WHILE_SCROLLING)) Detached(no) else Following(s)
    | UserScrolled => if (USER_INPUT_CANCELS) Following(Idle) else Following(s)
    | PostsArrived => Following(Requested)
    | Jump(_) => Following(Requested)
    | Issued => if (s == Requested) Following(Started) else Following(s)
    | OlderRequested => Following(s)
    | OlderShown(_) => Following(s)
    | OlderFailed => Following(s)
  }

  pure def onDetached(seen: int, e: Event): Follow = match e {
    | AtBottom => Following(Idle)
    | LeftBottom(_) => Detached(seen)
    | UserScrolled => Detached(seen)
    | PostsArrived => Detached(seen)
    | Jump(_) => Following(Requested)
    | Issued => Detached(seen)
    | OlderRequested => Detached(seen)
    | OlderShown(_) => Detached(seen)
    | OlderFailed => Detached(seen)
  }

  pure def transition(f: Follow, e: Event): Follow = match f {
    | Following(s) => onFollowing(s, e)
    | Detached(seen) => onDetached(seen, e)
  }

  /** The focus part of transition(): kept by both variants. */
  pure def onFocus(f: Focus, e: Event): Focus = match e {
    | Jump(no) => FRequested(no)
    | PostsArrived => if (FOCUS_ON_ARRIVAL) FRequested(0) else f
    | OlderRequested => FAwaitingOlder
    | OlderShown(more) => if (f == FAwaitingOlder) { if (not(more) or FOCUS_EVERY_OLDER_PAGE) FRequested(1) else FNone } else f
    | OlderFailed => if (f == FAwaitingOlder) FNone else f
    | Issued => match f { | FRequested(_) => FNone | _ => f }
    | _ => f
  }

  pure def wantsFocus(f: Focus): bool = match f { | FRequested(_) => true | _ => false }

  // --- fx() ---
  pure def wantsScroll(f: Follow): bool = match f {
    | Following(s) => s == Requested
    | Detached(_) => false
  }

  pure def unread(f: Follow, last: int): int = match f {
    | Following(_) => 0
    | Detached(seen) => last - seen
  }

  action keepGhosts = all { neverUp' = neverUp, yanked' = yanked, landed' = landed, jumped' = jumped }
  action keepFocus = all {
    focus' = focus, olderLeft' = olderLeft, olderPending' = olderPending,
    focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  action initFocus = all { focus' = FNone, olderLeft' = OLDER_PAGES, olderPending' = false, focusUnasked' = false, focusWithButton' = false, focusedOlder' = false }

  action init = any {
    all { follow' = Following(Idle), lastNo' = 1, view' = AtEnd, scrollPending' = false, userUp' = false, neverUp' = true, yanked' = false, landed' = false, jumped' = false, initFocus },
    all { follow' = Detached(1), lastNo' = 1, view' = Up, scrollPending' = false, userUp' = true, neverUp' = false, yanked' = false, landed' = false, jumped' = false, initFocus },
  }

  /** The realtime hook appended a post; the layout effect dispatches postsArrived. */
  action postsArrive = all {
    lastNo < MAX_POSTS,
    lastNo' = lastNo + 1,
    view' = if (view == AtEnd) Grown else view,
    follow' = transition(follow, PostsArrived),
    scrollPending' = scrollPending,
    userUp' = userUp,
    keepGhosts,
    val f = onFocus(focus, PostsArrived)
    all {
      focus' = onFocus(f, Issued),
      focusUnasked' = (focusUnasked or wantsFocus(f)),
      olderLeft' = olderLeft, olderPending' = olderPending, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
    },
  }

  /** The driver runs fx: scrollToBottom starts a smooth scroll, then `issued`. */
  action driverRun = all {
    wantsScroll(follow),
    follow' = transition(follow, Issued),
    scrollPending' = true,
    lastNo' = lastNo, view' = view, userUp' = userUp,
    keepGhosts, keepFocus,
  }

  /** A smooth-scroll step short of the end fires a scroll event. */
  action scrollStep = all {
    scrollPending,
    follow' = transition(follow, LeftBottom(lastNo)),
    scrollPending' = scrollPending,
    lastNo' = lastNo, view' = view, userUp' = userUp,
    keepGhosts, keepFocus,
  }

  action scrollLands = all {
    scrollPending,
    follow' = transition(follow, AtBottom),
    scrollPending' = false,
    view' = AtEnd,
    yanked' = (yanked or userUp),
    landed' = true,
    lastNo' = lastNo, userUp' = userUp, neverUp' = neverUp, jumped' = jumped,
    keepFocus,
  }

  action userScrollUp = all {
    follow' = transition(transition(follow, UserScrolled), LeftBottom(lastNo)),
    scrollPending' = false,
    view' = Up,
    userUp' = true,
    neverUp' = false,
    lastNo' = lastNo, yanked' = yanked, landed' = landed, jumped' = jumped,
    keepFocus,
  }

  action userScrollToEnd = all {
    follow' = transition(transition(follow, UserScrolled), AtBottom),
    scrollPending' = false,
    view' = AtEnd,
    userUp' = false,
    lastNo' = lastNo, neverUp' = neverUp, yanked' = yanked, landed' = landed, jumped' = jumped,
    keepFocus,
  }

  /** The badge's button: the reader asks to go to the newest post. */
  action pressBadge = all {
    follow' = transition(follow, Jump(lastNo)),
    userUp' = false,
    jumped' = true,
    scrollPending' = scrollPending, lastNo' = lastNo, view' = view,
    neverUp' = neverUp, yanked' = yanked, landed' = landed,
    // The badge disappears: focus goes to the newest post in the same dispatch, then `issued`.
    focus' = onFocus(onFocus(focus, Jump(lastNo)), Issued),
    olderLeft' = olderLeft, olderPending' = olderPending, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  /** The reader presses "前のレスを読む" (it exists while older pages are left and none is loading). */
  action pressOlder = all {
    olderLeft > 0,
    not(olderPending),
    focus' = onFocus(focus, OlderRequested),
    olderPending' = true,
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, userUp' = userUp, keepGhosts,
    olderLeft' = olderLeft, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  /** The older page is committed; the layout effect dispatches olderShown(hasMore). */
  action olderLoads = all {
    olderPending,
    val left = olderLeft - 1
    val f = onFocus(focus, OlderShown(left > 0))
    all {
      olderLeft' = left,
      focus' = onFocus(f, Issued),
      focusWithButton' = (focusWithButton or (wantsFocus(f) and left > 0)),
      focusedOlder' = (focusedOlder or wantsFocus(f)),
    },
    olderPending' = false,
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, userUp' = userUp, keepGhosts,
    focusUnasked' = focusUnasked,
  }

  action olderFails = all {
    olderPending,
    focus' = onFocus(focus, OlderFailed),
    olderPending' = false,
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, userUp' = userUp, keepGhosts,
    olderLeft' = olderLeft, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  /**
   * The reader's own action grows the page while no scroll of ours runs ("続きを読む", a resize): the end moves
   * below the viewport, so the reader now reads above it, without a scroll event.
   */
  action contentGrows = all {
    not(scrollPending),
    follow != Following(Requested),
    follow' = if (MEASURE_ON_GROW) transition(follow, LeftBottom(lastNo)) else follow,
    view' = Up,
    userUp' = true,
    neverUp' = false,
    scrollPending' = scrollPending, lastNo' = lastNo, yanked' = yanked, landed' = landed, jumped' = jumped,
    keepFocus,
  }

  action step = any { postsArrive, driverRun, scrollStep, scrollLands, userScrollUp, userScrollToEnd, pressBadge, contentGrows, pressOlder, olderLoads, olderFails }

  // --- invariants ---
  /** A reader who scrolled up is never pulled down by an automatic scroll. */
  val noYank = not(yanked)
  /** A reader who stays at the end keeps following, however the content grows. */
  val followsWhileNeverUp = neverUp implies match follow { | Following(_) => true | Detached(_) => false }
  /** The badge counts posts after the last one seen; it is never negative and 0 while following. */
  val badgeNonNegative = unread(follow, lastNo) >= 0
  /** No scroll is pending while detached. */
  val detachedNeverScrolls = match follow { | Detached(_) => not(scrollPending) | Following(_) => true }
  /** Focus moves only after the reader pressed a control (the badge, "前のレスを読む"), never because posts arrived. */
  val focusOnlyWhenAsked = not(focusUnasked)
  /** Focus leaves "前のレスを読む" only when the button is gone (the last older page). */
  val focusOnlyWhenButtonGone = not(focusWithButton)
  /** A focus request never outlives the dispatch that made it (one focus per press). */
  val focusRunsOnce = not(wantsFocus(focus))
  val safety = noYank and followsWhileNeverUp and badgeNonNegative and detachedNeverScrolls and focusOnlyWhenAsked and focusOnlyWhenButtonGone and focusRunsOnce

  // --- reachability witnesses (violated by design) ---
  val neverDetached = neverUp or match follow { | Following(_) => true | Detached(_) => false }
  val neverLanded = not(landed)
  val neverJumpedBack = not(jumped and landed)
  val neverFocusedOlder = not(focusedOlder)
}

module correct {
  import threadFollow(IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, MEASURE_ON_GROW = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugLeaveWhileScrolling {
  import threadFollow(IGNORE_LEFT_WHILE_SCROLLING = false, USER_INPUT_CANCELS = true, MEASURE_ON_GROW = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugIgnoreUserInput {
  import threadFollow(IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = false, MEASURE_ON_GROW = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugNoMeasureOnGrow {
  import threadFollow(IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, MEASURE_ON_GROW = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusOnArrival {
  import threadFollow(IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, MEASURE_ON_GROW = true, FOCUS_ON_ARRIVAL = true, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusEveryOlderPage {
  import threadFollow(IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, MEASURE_ON_GROW = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = true).*
}
