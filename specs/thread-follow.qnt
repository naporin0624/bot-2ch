// -*- mode: Bluespec; -*-
/**
 * Thread view, newest post first: new posts show at the top, or a sticky "▲ 新着 N 件" badge counts them while the
 * reader holds their place further down (design spec §9, docs/superpowers/plans/2026-12-19-order-limit.md).
 *
 * One reader of one thread. New posts are inserted above every loaded post. When the reader sees the top of the
 * list they just appear there. When the reader has scrolled down, anything that changes the height above them (new
 * posts, a post above replaced by the deleted notice, a "続きを読む" opening above) pushes what they are reading;
 * the view holds the reader's place with one mechanism for all of them: the driver remembers the first visible post
 * and its top, and on `layoutChanged` (dispatched by the commit that adds posts and by the list's ResizeObserver,
 * both before paint) scrolls by how far that post moved (holdPosition). The badge counts the posts after `seenNo`.
 * Native scroll anchoring is off, so the hold has exactly one owner.
 *
 * The driver measures the start sentinel on every scroll event and list resize: `seesTop` / `leftTop{down}`. Our
 * two scrolls go both ways (the badge's smooth scroll up, the instant hold down), so the reader is told apart by
 * input events, dispatched as `userScrolled(input)` before that scroll's measurement:
 *   Scroll (wheel, touch, scrolling keys): the reader scrolls. It cancels our jump.
 *   Press (pointerdown, other keys): may not scroll at all (a click, Tab-unrelated keys); it does not cancel our
 *     jump. A press that drags the scrollbar down shows as a `leftTop` moving down, which ends the jump.
 *   Focus (Tab / Shift+Tab): the browser scrolls the focused element into view. Reaching the top this way does not
 *     clear a badge that counts something, so a keyboard reader walking up the list reaches it (it sits before
 *     the list in tab order); their place is still held, and the badge counts what arrives meanwhile. With nothing
 *     unread, Tab reaching the top is the top: new posts show there.
 * A smooth-scroll step short of the top moving up is a `leftTop` while our scroll runs; it must not count as the
 * reader leaving, or a post arriving mid-jump would hold (scroll down) and cancel the jump.
 *
 * Focus (a11y): a control the reader pressed that disappears must not drop focus to <body>. The badge goes away when
 * pressed, so focus moves to the newest post; "古いレスを読む" (at the bottom) goes away after the last older page,
 * so focus moves to the first post shown by that page (the post right below where the button was). Focus moves only
 * then: never on arriving posts, never while the button is still there.
 *
 * Mirrors apps/web/src/features/thread/follow.ts 1:1:
 *   Follow variants      <-> FollowState (atTop{scroll: idle | requested | started} / reading{seenNo, hold, movedBy})
 *   (reading.residual, the sub-pixel a hold could not scroll, and its `held` event are not modelled: they only
 *    keep whole-pixel scrolling from drifting and never change a variant or an effect's kind)
 *   focus                <-> FollowState.focus (none | awaitingOlder | requested{no}), kept by both variants
 *   transition()         <-> transition(); onFocus is its focus part
 *   fx()                 <-> fx() (atTop + requested -> scrollToTop; reading + hold -> holdPosition; focus -> focusPost)
 *   pressBadge / postsArrive / postAboveResized <-> the driver: run fx in the same dispatch, then `issued`
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-follow.qnt
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                        # holds
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugNoHold --invariant=noShift --max-samples 10000 --max-steps 30                       # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugHoldArrivalsOnly --invariant=noShift --max-samples 10000 --max-steps 30             # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugHoldAlways --invariant=newestShownAtTop --max-samples 10000 --max-steps 30          # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugLeaveWhileScrolling --invariant=noHoldWhileJumping --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreUserInput --invariant=noShift --max-samples 10000 --max-steps 30              # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugPressCancelsJump --invariant=noHoldWhileJumping --max-samples 10000 --max-steps 30   # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreDragDown --invariant=noShift --max-samples 10000 --max-steps 30               # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusClearsBadge --invariant=badgeKeptForKeyboard --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugTabTopStaysReading --invariant=topFollowsWhenAllRead --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugSeenResetOnScroll --invariant=unreadCountsArrivals --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusOnArrival --invariant=focusOnlyWhenAsked --max-samples 10000 --max-steps 30     # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusEveryOlderPage --invariant=focusOnlyWhenButtonGone --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverReading --max-samples 10000 --max-steps 30                     # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverHeld --max-samples 10000 --max-steps 30                        # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverHeldResize --max-samples 10000 --max-steps 30                  # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverJumpedBack --max-samples 10000 --max-steps 30                  # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverKeyboardBadge --max-samples 10000 --max-steps 30               # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverFocusedOlder --max-samples 10000 --max-steps 30                # violated by design (witness)
 */
module threadFollow {
  /** false models a view that lets a layout change above push the reader's place down (no compensation). */
  const HOLD_WHILE_READING: bool
  /** false models a driver that holds only when posts arrive, not when a post above changes height. */
  const RESIZE_HOLDS: bool
  /** true models a view that holds the place even at the top (native anchoring left on): new posts land above it. */
  const HOLD_ALWAYS: bool
  /** false models a view that counts any scroll event short of the top as the reader leaving, even our jump's. */
  const IGNORE_LEFT_WHILE_SCROLLING: bool
  /** false models a view that keeps its pending jump when the reader scrolls. */
  const USER_INPUT_CANCELS: bool
  /** true models a view that cancels its jump on any press (a click, an unrelated key). */
  const PRESS_CANCELS: bool
  /** false models a view that keeps its jump when the reader drags the page down mid-jump. */
  const DOWN_LEAVES: bool
  /** false models a view that clears the badge when Tab focus reaches the top. */
  const FOCUS_KEEPS_BADGE: bool
  /** true models a view that stays in reading whenever Tab reached the top, even with nothing unread. */
  const TAB_TOP_ALWAYS_READING: bool
  /** true models a view that resets the count whenever the reader scrolls further down. */
  const SEEN_RESET_ON_SCROLL: bool
  /** true models a view that moves focus to the newest post whenever posts arrive. */
  const FOCUS_ON_ARRIVAL: bool
  /** true models a view that moves focus after every older page, not only the last. */
  const FOCUS_EVERY_OLDER_PAGE: bool

  type Scroll = Idle | Requested | Started
  type Hold = HNone | HRequested
  type Mover = ByReader | ByFocus
  type Follow = AtTop(Scroll) | Reading({ seen: int, hold: Hold, movedBy: Mover })
  type Input = ScrollInput | PressInput | FocusInput
  type Focus = FNone | FAwaitingOlder | FRequested(int)
  type Event = SeesTop(int) | LeftTop({ no: int, down: bool }) | UserScrolled(Input) | LayoutChanged | Jump(int) | Issued | OlderRequested | OlderShown({ no: int, more: bool }) | OlderFailed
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
  /** Ghosts: Tab focus reaching the top took the badge away; posts that arrived while the reader was down. */
  var badgeLostByFocus: bool
  var arrived: int
  /** Ghosts (witnesses): a hold ran; one ran for a resize; the badge was pressed; a jump landed. */
  var held: bool
  var heldResize: bool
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
  pure def leaves(s: Scroll, down: bool): bool = s == Idle or not(IGNORE_LEFT_WHILE_SCROLLING) or (down and DOWN_LEAVES)
  pure def cancels(i: Input): bool = USER_INPUT_CANCELS and (i != PressInput or PRESS_CANCELS)

  pure def onAtTop(s: Scroll, e: Event): Follow = match e {
    | SeesTop(_) => if (s == Started) AtTop(Idle) else AtTop(s)
    | LeftTop(m) => if (leaves(s, m.down)) Reading({ seen: m.no, hold: HNone, movedBy: ByReader }) else AtTop(s)
    | UserScrolled(i) => if (cancels(i)) AtTop(Idle) else AtTop(s)
    | LayoutChanged => AtTop(s)
    | Jump(_) => AtTop(Requested)
    | Issued => if (s == Requested) AtTop(Started) else AtTop(s)
    | OlderRequested => AtTop(s)
    | OlderShown(_) => AtTop(s)
    | OlderFailed => AtTop(s)
  }

  pure def onReading(r: { seen: int, hold: Hold, movedBy: Mover }, e: Event): Follow = match e {
    | SeesTop(last) => if (r.movedBy == ByFocus and FOCUS_KEEPS_BADGE and (last > r.seen or TAB_TOP_ALWAYS_READING)) Reading(r) else AtTop(Idle)
    | LeftTop(m) => if (SEEN_RESET_ON_SCROLL) Reading({ ...r, seen: m.no }) else Reading(r)
    | UserScrolled(i) => Reading({ ...r, movedBy: if (i == FocusInput) ByFocus else ByReader })
    | LayoutChanged => if (HOLD_WHILE_READING) Reading({ ...r, hold: HRequested }) else Reading(r)
    | Jump(_) => AtTop(Requested)
    | Issued => Reading({ ...r, hold: HNone })
    | OlderRequested => Reading(r)
    | OlderShown(_) => Reading(r)
    | OlderFailed => Reading(r)
  }

  pure def transition(f: Follow, e: Event): Follow = match f {
    | AtTop(s) => onAtTop(s, e)
    | Reading(r) => onReading(r, e)
  }

  /** The focus part of transition(): kept by both variants. */
  pure def onFocus(f: Focus, e: Event): Focus = match e {
    | Jump(no) => FRequested(no)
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

  /** The arrivals counted while down: kept while reading, reset at the top. */
  def arrivedAfter(f: Follow, extra: int): int = if (isReading(f)) arrived + extra else 0

  action keepGhosts = all {
    shifted' = shifted, hiddenNewest' = hiddenNewest, heldWhileJumping' = heldWhileJumping, held' = held, heldResize' = heldResize, jumped' = jumped, landed' = landed,
  }
  action keepFocus = all {
    focus' = focus, olderLeft' = olderLeft, olderPending' = olderPending,
    focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }
  action initGhosts = all {
    shifted' = false, hiddenNewest' = false, heldWhileJumping' = false, held' = false, heldResize' = false, jumped' = false, landed' = false,
    badgeLostByFocus' = false, arrived' = 0,
    focus' = FNone, olderLeft' = OLDER_PAGES, olderPending' = false, focusUnasked' = false, focusWithButton' = false, focusedOlder' = false,
  }

  action init = any {
    all { follow' = AtTop(Idle), lastNo' = 1, view' = Top, scrollPending' = false, initGhosts },
    all { follow' = Reading({ seen: 1, hold: HNone, movedBy: ByReader }), lastNo' = 1, view' = Down, scrollPending' = false, initGhosts },
  }

  /**
   * Something above the reader changed height: `arriving` new posts were inserted at the top (the commit's layout
   * effect), or a post above was resized (the ResizeObserver). Both dispatch layoutChanged and run fx before paint.
   * A hold scrolls by how far the remembered post moved (an instant scroll: it cancels a smooth one).
   */
  action layoutShifts(arriving: bool): bool = all {
    val dispatched = arriving or RESIZE_HOLDS
    val f = if (dispatched) transition(follow, LayoutChanged) else follow
    val holds = wantsHold(f) or (HOLD_ALWAYS and arriving)
    val last = if (arriving) lastNo + 1 else lastNo
    val after = if (wantsHold(f)) transition(f, Issued) else f
    all {
      follow' = after,
      shifted' = (shifted or (view == Down and not(scrollPending) and not(holds))),
      hiddenNewest' = (hiddenNewest or (arriving and holds and view == Top and unread(after, last) == 0)),
      heldWhileJumping' = (heldWhileJumping or (holds and scrollPending)),
      held' = (held or holds),
      heldResize' = (heldResize or (holds and not(arriving))),
      scrollPending' = (scrollPending and not(holds)),
      lastNo' = last,
      arrived' = arrivedAfter(after, if (arriving) 1 else 0),
    },
    view' = view,
    jumped' = jumped, landed' = landed, badgeLostByFocus' = badgeLostByFocus,
    val fo = if (arriving and FOCUS_ON_ARRIVAL) FRequested(lastNo + 1) else focus
    all {
      focus' = onFocus(fo, Issued),
      focusUnasked' = (focusUnasked or wantsFocus(fo)),
      olderLeft' = olderLeft, olderPending' = olderPending, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
    },
  }

  action postsArrive = all { lastNo < MAX_POSTS, layoutShifts(true) }
  action postAboveResized = all { view == Down, layoutShifts(false) }

  /** A smooth-scroll step short of the top (moving up) fires a scroll event. */
  action scrollStep = all {
    scrollPending,
    follow' = transition(follow, LeftTop({ no: lastNo, down: false })),
    scrollPending' = scrollPending,
    lastNo' = lastNo, view' = view, arrived' = arrivedAfter(transition(follow, LeftTop({ no: lastNo, down: false })), 0), badgeLostByFocus' = badgeLostByFocus,
    keepGhosts, keepFocus,
  }

  action scrollLands = all {
    scrollPending,
    val f = transition(follow, SeesTop(lastNo))
    all { follow' = f, arrived' = arrivedAfter(f, 0) },
    scrollPending' = false,
    view' = Top,
    landed' = true,
    lastNo' = lastNo, shifted' = shifted, hiddenNewest' = hiddenNewest, heldWhileJumping' = heldWhileJumping, held' = held, heldResize' = heldResize, jumped' = jumped,
    badgeLostByFocus' = badgeLostByFocus,
    keepFocus,
  }

  /** The reader scrolls down (wheel / touch / keys, then the scroll event's measurement); a reader scroll ends our jump. */
  action userScrollDown = all {
    val f = transition(transition(follow, UserScrolled(ScrollInput)), LeftTop({ no: lastNo, down: true }))
    all { follow' = f, arrived' = arrivedAfter(f, 0) },
    scrollPending' = false, view' = Down, lastNo' = lastNo, badgeLostByFocus' = badgeLostByFocus,
    keepGhosts, keepFocus,
  }

  action userScrollToTop = all {
    val f = transition(transition(follow, UserScrolled(ScrollInput)), SeesTop(lastNo))
    all { follow' = f, arrived' = arrivedAfter(f, 0) },
    scrollPending' = false, view' = Top, lastNo' = lastNo, badgeLostByFocus' = badgeLostByFocus,
    keepGhosts, keepFocus,
  }

  /** A click or an unrelated key: no scroll of its own, so our smooth scroll keeps going. */
  action userPresses = all {
    val f = transition(follow, UserScrolled(PressInput))
    all { follow' = f, arrived' = arrivedAfter(f, 0) },
    scrollPending' = scrollPending, view' = view, lastNo' = lastNo, badgeLostByFocus' = badgeLostByFocus,
    keepGhosts, keepFocus,
  }

  /** The reader drags the scrollbar down mid-anything: a press, then a scroll event moving down (the drag ends our smooth scroll). */
  action userDragsDown = all {
    val f = transition(transition(follow, UserScrolled(PressInput)), LeftTop({ no: lastNo, down: true }))
    all { follow' = f, arrived' = arrivedAfter(f, 0) },
    scrollPending' = false, view' = Down, lastNo' = lastNo, badgeLostByFocus' = badgeLostByFocus,
    keepGhosts, keepFocus,
  }

  /** Shift+Tab walks focus up to the newest posts; the browser scrolls them into view. */
  action userTabsToTop = all {
    val f = transition(transition(follow, UserScrolled(FocusInput)), SeesTop(lastNo))
    all {
      follow' = f,
      arrived' = arrivedAfter(f, 0),
      badgeLostByFocus' = (badgeLostByFocus or (unread(follow, lastNo) > 0 and unread(f, lastNo) == 0)),
    },
    scrollPending' = false, view' = Top, lastNo' = lastNo,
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
    arrived' = 0,
    scrollPending' = true, lastNo' = lastNo, view' = view, badgeLostByFocus' = badgeLostByFocus,
    shifted' = shifted, hiddenNewest' = hiddenNewest, heldWhileJumping' = heldWhileJumping, held' = held, heldResize' = heldResize, landed' = landed,
    // The badge disappears: focus goes to the newest post in the same dispatch, then `issued`.
    focus' = onFocus(onFocus(focus, Jump(lastNo)), Issued),
    olderLeft' = olderLeft, olderPending' = olderPending, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  action keepView = all {
    follow' = follow, lastNo' = lastNo, view' = view, scrollPending' = scrollPending, arrived' = arrived, badgeLostByFocus' = badgeLostByFocus, keepGhosts,
  }

  /** The reader presses "古いレスを読む" (it exists while older pages are left and none is loading). */
  action pressOlder = all {
    olderLeft > 0,
    not(olderPending),
    focus' = onFocus(focus, OlderRequested),
    olderPending' = true,
    keepView,
    olderLeft' = olderLeft, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  /** The older page is committed below the list; the layout effect dispatches olderShown(its newest no, hasMore). */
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
    keepView,
    focusUnasked' = focusUnasked,
  }

  action olderFails = all {
    olderPending,
    focus' = onFocus(focus, OlderFailed),
    olderPending' = false,
    keepView,
    olderLeft' = olderLeft, focusUnasked' = focusUnasked, focusWithButton' = focusWithButton, focusedOlder' = focusedOlder,
  }

  action step = any {
    postsArrive, postAboveResized, scrollStep, scrollLands, userScrollDown, userScrollToTop, userPresses, userDragsDown, userTabsToTop,
    pressBadge, pressOlder, olderLoads, olderFails,
  }

  // --- invariants ---
  /** What a reader further down is reading never moves when the height above it changes. */
  val noShift = not(shifted)
  /** A reader at the top sees new posts appear there: no hold pushes them above the viewport uncounted. */
  val newestShownAtTop = not(hiddenNewest)
  /** At the top with nothing unread, the view follows the top (so the next post shows there, Tab or not). */
  val topFollowsWhenAllRead = (view == Top and unread(follow, lastNo) == 0 and not(scrollPending)) implies not(isReading(follow))
  /** A jump to the top is never cancelled by our own hold. */
  val noHoldWhileJumping = not(heldWhileJumping)
  /** The badge counts exactly the posts that arrived while the reader was down, and 0 at the top. */
  val unreadCountsArrivals = unread(follow, lastNo) == arrived
  /** Tab focus reaching the top keeps the badge, so the keyboard reaches it (it sits before the list). */
  val badgeKeptForKeyboard = not(badgeLostByFocus)
  /** A hold request never outlives the dispatch that made it; no jump of ours is pending while reading. */
  val holdRunsOnce = not(wantsHold(follow))
  val readingNeverJumps = isReading(follow) implies not(scrollPending)
  /** Focus moves only after the reader pressed a control (the badge, "古いレスを読む"), never because posts arrived. */
  val focusOnlyWhenAsked = not(focusUnasked)
  /** Focus leaves "古いレスを読む" only when the button is gone (the last older page). */
  val focusOnlyWhenButtonGone = not(focusWithButton)
  /** A focus request never outlives the dispatch that made it (one focus per press). */
  val focusRunsOnce = not(wantsFocus(focus))
  val safety = noShift and newestShownAtTop and topFollowsWhenAllRead and noHoldWhileJumping and unreadCountsArrivals and badgeKeptForKeyboard and holdRunsOnce and readingNeverJumps and focusOnlyWhenAsked and focusOnlyWhenButtonGone and focusRunsOnce

  // --- reachability witnesses (violated by design) ---
  val neverReading = not(isReading(follow) and unread(follow, lastNo) > 0)
  val neverHeld = not(held)
  val neverHeldResize = not(heldResize)
  val neverJumpedBack = not(jumped and landed)
  /** The badge shows at the top: reached by Tab, so the keyboard can press it. */
  val neverKeyboardBadge = not(view == Top and unread(follow, lastNo) > 0)
  val neverFocusedOlder = not(focusedOlder)
}

module correct {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugNoHold {
  import threadFollow(HOLD_WHILE_READING = false, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugHoldArrivalsOnly {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = false, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugHoldAlways {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = true, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugLeaveWhileScrolling {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = false, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = false, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugIgnoreUserInput {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = false, PRESS_CANCELS = false, DOWN_LEAVES = false, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugPressCancelsJump {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = true, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugIgnoreDragDown {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = false, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusClearsBadge {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = false, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugSeenResetOnScroll {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = true, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusOnArrival {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = true, FOCUS_EVERY_OLDER_PAGE = false).*
}

module bugFocusEveryOlderPage {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = false, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = true).*
}

module bugTabTopStaysReading {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, HOLD_ALWAYS = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, DOWN_LEAVES = true, FOCUS_KEEPS_BADGE = true, TAB_TOP_ALWAYS_READING = true, SEEN_RESET_ON_SCROLL = false, FOCUS_ON_ARRIVAL = false, FOCUS_EVERY_OLDER_PAGE = false).*
}
