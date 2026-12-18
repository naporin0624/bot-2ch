// -*- mode: Bluespec; -*-
/**
 * Thread view, newest post first: new posts show at the top, or a sticky "▲ 新着 N 件" badge counts them while the
 * reader holds their place further down (design spec §9, docs/superpowers/plans/2026-12-19-order-limit.md).
 *
 * One reader of one thread. New posts are inserted above every loaded post. When the reader sees the top of the
 * list they just appear there. When the reader has scrolled down, the insert pushes what they are reading down by
 * the height of the new posts; the view holds the reader's place by scrolling down by exactly that height in the
 * same commit, before paint (holdPosition), and the badge counts the posts after `seenNo`. Native scroll anchoring
 * is off, so the hold has exactly one owner.
 *
 * The driver measures the start sentinel on every scroll event and list resize: `seesTop` / `leftTop`. Our two
 * scrolls go both ways (the badge's smooth scroll up, the instant hold down), so the reader is told apart by input
 * events (wheel, touch, keys, pointer): `userScrolled`, dispatched before that scroll's measurement. A smooth-scroll
 * step short of the top is a `leftTop` while our scroll runs; it must not count as the reader leaving, or a post
 * arriving mid-jump would hold (scroll down) and cancel the jump. The browser cancels a smooth scroll on reader
 * input, and an instant scroll of ours cancels it too.
 *
 * Focus (a11y): a control the reader pressed that disappears must not drop focus to <body>. The badge goes away when
 * pressed, so focus moves to the newest post; "古いレスを読む" (at the bottom) goes away after the last older page,
 * so focus moves to the first post shown by that page (the post right below where the button was). Focus moves only
 * then: never on arriving posts, never while the button is still there.
 *
 * Mirrors apps/web/src/features/thread/follow.ts 1:1:
 *   Follow variants      <-> FollowState (atTop{scroll: idle | requested | started} / reading{seenNo, hold})
 *   (reading.residual, the sub-pixel a hold could not scroll, and its `held` event are not modelled: they only
 *    keep whole-pixel scrolling from drifting and never change a variant or an effect's kind)
 *   focus                <-> FollowState.focus (none | awaitingOlder | requested{no}), kept by both variants
 *   transition()         <-> transition(); onFocus is its focus part
 *   fx()                 <-> fx() (atTop + requested -> scrollToTop; reading + hold -> holdPosition; focus -> focusPost)
 *   pressBadge / postsArrive <-> the driver: run fx in the same dispatch, then `issued`
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-follow.qnt
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                        # holds
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugNoHold --invariant=noShift --max-samples 10000 --max-steps 30                       # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugHoldAlways --invariant=newestShownAtTop --max-samples 10000 --max-steps 30          # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugLeaveWhileScrolling --invariant=noHoldWhileJumping --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreUserInput --invariant=noShift --max-samples 10000 --max-steps 30              # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusOnArrival --invariant=focusOnlyWhenAsked --max-samples 10000 --max-steps 30     # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusEveryOlderPage --invariant=focusOnlyWhenButtonGone --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverReading --max-samples 10000 --max-steps 30                     # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverHeld --max-samples 10000 --max-steps 30                        # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverJumpedBack --max-samples 10000 --max-steps 30                  # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverFocusedOlder --max-samples 10000 --max-steps 30                # violated by design (witness)
 */
module threadFollow {
  /** false models a view that lets inserted posts push the reader's place down (no compensation). */
  const HOLD_WHILE_READING: bool
  /** true models a view that holds the place even at the top (native anchoring left on): new posts land above it. */
  const HOLD_ALWAYS: bool
  /** false models a view that counts any scroll event short of the top as the reader leaving, even our jump's. */
  const IGNORE_LEFT_WHILE_SCROLLING: bool
  /** false models a view that keeps its pending jump when the reader scrolls. */
  const USER_INPUT_CANCELS: bool
  /** true models a view that moves focus to the newest post whenever posts arrive. */
  const FOCUS_ON_ARRIVAL: bool
  /** true models a view that moves focus after every older page, not only the last. */
  const FOCUS_EVERY_OLDER_PAGE: bool

  type Scroll = Idle | Requested | Started
  type Hold = HNone | HRequested(int)
  type Follow = AtTop(Scroll) | Reading({ seen: int, hold: Hold })
  type Focus = FNone | FAwaitingOlder | FRequested(int)
  type Event = SeesTop | LeftTop(int) | UserScrolled | PostsArrived(int) | Jump(int) | Issued | OlderRequested | OlderShown({ no: int, more: bool }) | OlderFailed
  /** Where the viewport is: at the start of the list, or further down. */
  type View = Top | Down

  pure val MAX_POSTS = 6
  pure val OLDER_PAGES = 2

  var follow: Follow
  var lastNo: int
  var view: View
  /** Environment: a smooth scroll to the top the driver started that has not landed or been cancelled. */
  var scrollPending: bool
  /** Ghosts: what a reader further down was reading moved / a hold hid new posts at the top / a hold ran mid-jump. */
  var shifted: bool
  var hiddenNewest: bool
  var heldWhileJumping: bool
  /** Ghosts (witnesses): a hold ran; the badge was pressed; a jump landed. */
  var held: bool
  var jumped: bool
  var landed: bool
  var focus: Focus
  /** Environment: older pages not loaded yet, and whether one is being fetched. */
  var olderLeft: int
  var olderPending: bool
  /** Ghosts: focus moved without the reader asking / while the older button was still there / to an older page. */
  var focusUnasked: bool
  var focusWithButton: bool
  var focusedOlder: bool

  // --- transition() ---
  pure def onAtTop(s: Scroll, e: Event): Follow = match e {
    | SeesTop => if (s == Started) AtTop(Idle) else AtTop(s)
    | LeftTop(no) => if (s == Idle or not(IGNORE_LEFT_WHILE_SCROLLING)) Reading({ seen: no, hold: HNone }) else AtTop(s)
    | UserScrolled => if (USER_INPUT_CANCELS) AtTop(Idle) else AtTop(s)
    | PostsArrived(_) => AtTop(s)
    | Jump(_) => AtTop(Requested)
    | Issued => if (s == Requested) AtTop(Started) else AtTop(s)
    | OlderRequested => AtTop(s)
    | OlderShown(_) => AtTop(s)
    | OlderFailed => AtTop(s)
  }

  pure def onReading(seen: int, h: Hold, e: Event): Follow = match e {
    | SeesTop => AtTop(Idle)
    | LeftTop(_) => Reading({ seen: seen, hold: h })
    | UserScrolled => Reading({ seen: seen, hold: h })
    | PostsArrived(top) => if (HOLD_WHILE_READING) Reading({ seen: seen, hold: HRequested(top) }) else Reading({ seen: seen, hold: h })
    | Jump(_) => AtTop(Requested)
    | Issued => Reading({ seen: seen, hold: HNone })
    | OlderRequested => Reading({ seen: seen, hold: h })
    | OlderShown(_) => Reading({ seen: seen, hold: h })
    | OlderFailed => Reading({ seen: seen, hold: h })
  }

  pure def transition(f: Follow, e: Event): Follow = match f {
    | AtTop(s) => onAtTop(s, e)
    | Reading(r) => onReading(r.seen, r.hold, e)
  }

  /** The focus part of transition(): kept by both variants. */
  pure def onFocus(f: Focus, e: Event): Focus = match e {
    | Jump(no) => FRequested(no)
    | PostsArrived(top) => if (FOCUS_ON_ARRIVAL) FRequested(top + 1) else f
    | OlderRequested => FAwaitingOlder
    | OlderShown(page) => if (f == FAwaitingOlder) { if (not(page.more) or FOCUS_EVERY_OLDER_PAGE) FRequested(page.no) else FNone } else f
    | OlderFailed => if (f == FAwaitingOlder) FNone else f
    | Issued => match f { | FRequested(_) => FNone | _ => f }
    | _ => f
  }

  pure def wantsFocus(f: Focus): bool = match f { | FRequested(_) => true | _ => false }

  // --- fx() ---
  pure def wantsScroll(f: Follow): bool = match f {
    | AtTop(s) => s == Requested
    | Reading(_) => false
  }

  pure def wantsHold(f: Follow): bool = match f {
    | AtTop(_) => false
    | Reading(r) => r.hold != HNone
  }

  pure def unread(f: Follow, last: int): int = match f {
    | AtTop(_) => 0
    | Reading(r) => last - r.seen
  }

  pure def isReading(f: Follow): bool = match f { | AtTop(_) => false | Reading(_) => true }

  action keepGhosts = all { shifted' = shifted, hiddenNewest' = hiddenNewest, heldWhileJumping' = heldWhileJumping, held' = held, jumped' = jumped, landed' = landed }
  action keepFocus = all {
    focus' = focus, olderLeft' = olderLeft, olderPending' = olderPending,
    focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }
  action initGhosts = all {
    shifted' = false, hiddenNewest' = false, heldWhileJumping' = false, held' = false, jumped' = false, landed' = false,
    focus' = FNone, olderLeft' = OLDER_PAGES, olderPending' = false, focusUnasked' = false, focusWithButton' = false, focusedOlder' = false,
  }

  action init = any {
    all { follow' = AtTop(Idle), lastNo' = 1, view' = Top, scrollPending' = false, initGhosts },
    all { follow' = Reading({ seen: 1, hold: HNone }), lastNo' = 1, view' = Down, scrollPending' = false, initGhosts },
  }

  /**
   * The realtime hook put a new post above the list; the layout effect dispatches postsArrived(previous newest no)
   * and runs fx before paint. A hold scrolls down by the inserted height (an instant scroll: it cancels a smooth one).
   */
  action postsArrive = all {
    lastNo < MAX_POSTS,
    val f = transition(follow, PostsArrived(lastNo))
    val holds = wantsHold(f) or HOLD_ALWAYS
    all {
      follow' = if (wantsHold(f)) transition(f, Issued) else f,
      shifted' = (shifted or (view == Down and not(scrollPending) and not(holds))),
      hiddenNewest' = (hiddenNewest or (holds and view == Top)),
      heldWhileJumping' = (heldWhileJumping or (holds and scrollPending)),
      held' = (held or holds),
      scrollPending' = (scrollPending and not(holds)),
    },
    lastNo' = lastNo + 1,
    view' = view,
    jumped' = jumped, landed' = landed,
    val fo = onFocus(focus, PostsArrived(lastNo))
    all {
      focus' = onFocus(fo, Issued),
      focusUnasked' = (focusUnasked or wantsFocus(fo)),
      olderLeft' = olderLeft, olderPending' = olderPending, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
    },
  }

  /** A smooth-scroll step short of the top fires a scroll event. */
  action scrollStep = all {
    scrollPending,
    follow' = transition(follow, LeftTop(lastNo)),
    scrollPending' = scrollPending,
    lastNo' = lastNo, view' = view,
    keepGhosts, keepFocus,
  }

  action scrollLands = all {
    scrollPending,
    follow' = transition(follow, SeesTop),
    scrollPending' = false,
    view' = Top,
    landed' = true,
    lastNo' = lastNo, shifted' = shifted, hiddenNewest' = hiddenNewest, heldWhileJumping' = heldWhileJumping, held' = held, jumped' = jumped,
    keepFocus,
  }

  /** The reader scrolls down (input event, then the scroll event's measurement). */
  action userScrollDown = all {
    follow' = transition(transition(follow, UserScrolled), LeftTop(lastNo)),
    scrollPending' = false,
    view' = Down,
    lastNo' = lastNo,
    keepGhosts, keepFocus,
  }

  action userScrollToTop = all {
    follow' = transition(transition(follow, UserScrolled), SeesTop),
    scrollPending' = false,
    view' = Top,
    lastNo' = lastNo,
    keepGhosts, keepFocus,
  }

  /**
   * The badge's button (shown while it counts something): the reader asks for the newest post. The driver runs fx
   * in the same dispatch: scrollToTop starts a smooth scroll, then `issued`.
   */
  action pressBadge = all {
    unread(follow, lastNo) > 0,
    val f = transition(follow, Jump(lastNo))
    all { wantsScroll(f), follow' = transition(f, Issued) },
    jumped' = true,
    scrollPending' = true, lastNo' = lastNo, view' = view,
    shifted' = shifted, hiddenNewest' = hiddenNewest, heldWhileJumping' = heldWhileJumping, held' = held, landed' = landed,
    // The badge disappears: focus goes to the newest post in the same dispatch, then `issued`.
    focus' = onFocus(onFocus(focus, Jump(lastNo)), Issued),
    olderLeft' = olderLeft, olderPending' = olderPending, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  /** The reader presses "古いレスを読む" (it exists while older pages are left and none is loading). */
  action pressOlder = all {
    olderLeft > 0,
    not(olderPending),
    focus' = onFocus(focus, OlderRequested),
    olderPending' = true,
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, keepGhosts,
    olderLeft' = olderLeft, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  /** The older page is committed; the layout effect dispatches olderShown(its newest no, hasMore). */
  action olderLoads = all {
    olderPending,
    val left = olderLeft - 1
    val f = onFocus(focus, OlderShown({ no: -left, more: left > 0 }))
    all {
      olderLeft' = left,
      focus' = onFocus(f, Issued),
      focusWithButton' = (focusWithButton or (wantsFocus(f) and left > 0)),
      focusedOlder' = (focusedOlder or wantsFocus(f)),
    },
    olderPending' = false,
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, keepGhosts,
    focusUnasked' = focusUnasked,
  }

  action olderFails = all {
    olderPending,
    focus' = onFocus(focus, OlderFailed),
    olderPending' = false,
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, keepGhosts,
    olderLeft' = olderLeft, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  action step = any { postsArrive, scrollStep, scrollLands, userScrollDown, userScrollToTop, pressBadge, pressOlder, olderLoads, olderFails }

  // --- invariants ---
  /** What a reader further down is reading never moves when posts arrive above it. */
  val noShift = not(shifted)
  /** A reader at the top sees new posts appear there: no hold pushes them above the viewport. */
  val newestShownAtTop = not(hiddenNewest)
  /** A jump to the top is never cancelled by our own hold. */
  val noHoldWhileJumping = not(heldWhileJumping)
  /** The badge counts posts after the last one seen; it is never negative and 0 at the top. */
  val badgeNonNegative = unread(follow, lastNo) >= 0
  /** A hold request never outlives the dispatch that made it; no jump of ours is pending while reading. */
  val holdRunsOnce = not(wantsHold(follow))
  val readingNeverJumps = isReading(follow) implies not(scrollPending)
  /** Focus moves only after the reader pressed a control (the badge, "古いレスを読む"), never because posts arrived. */
  val focusOnlyWhenAsked = not(focusUnasked)
  /** Focus leaves "古いレスを読む" only when the button is gone (the last older page). */
  val focusOnlyWhenButtonGone = not(focusWithButton)
  /** A focus request never outlives the dispatch that made it (one focus per press). */
  val focusRunsOnce = not(wantsFocus(focus))
  val safety = noShift and newestShownAtTop and noHoldWhileJumping and badgeNonNegative and holdRunsOnce and readingNeverJumps and focusOnlyWhenAsked and focusOnlyWhenButtonGone and focusRunsOnce

  // --- reachability witnesses (violated by design) ---
  val neverReading = not(isReading(follow) and unread(follow, lastNo) > 0)
  val neverHeld = not(held)
  val neverJumpedBack = not(jumped and landed)
  val neverFocusedOlder = not(focusedOlder)
}

module correct {
  import threadFollow(HOLD_WHILE_READING = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugNoHold {
  import threadFollow(HOLD_WHILE_READING = false, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugHoldAlways {
  import threadFollow(HOLD_WHILE_READING = true, HOLD_ALWAYS = true, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugLeaveWhileScrolling {
  import threadFollow(HOLD_WHILE_READING = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = false, USER_INPUT_CANCELS = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugIgnoreUserInput {
  import threadFollow(HOLD_WHILE_READING = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusOnArrival {
  import threadFollow(HOLD_WHILE_READING = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, FOCUS_ON_ARRIVAL = true, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusEveryOlderPage {
  import threadFollow(HOLD_WHILE_READING = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = true).*
}
