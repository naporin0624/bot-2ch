// -*- mode: Bluespec; -*-
/**
 * Thread view, oldest post first (2ch order, design spec §9, docs/superpowers/plans/2026-12-19-thread-asc.md).
 *
 * One reader of one thread. The page opens at >>1 with a bounded first page; the thread's end S is the head read's
 * postCount, and the posts after S come from the stream, appended at the bottom. Posts between the loaded ranges are
 * a gap marker (the gap reads live in thread-ranges.qnt; here they only matter as height inserted above the reader
 * and as a button that may disappear).
 *
 * At the end of the thread (the end sentinel in view with the newest post loaded) the view follows: an arrival
 * requests a scroll to the end. Above it the view does not move: anything that changes the height above the reader
 * (a gap page inserted above, a post above resized, the deleted notice) is compensated by one mechanism, the place
 * hold (the driver remembers the first visible post and its top; `layoutChanged` / `postsArrived`, dispatched before
 * paint, make fx scroll by how far it moved). Native scroll anchoring is off, so the hold has exactly one owner. A
 * sticky "▼ N new posts" badge counts the posts after `seenNo`; it starts at S, not at the loaded max (the middle of a
 * long thread is not "new"). Pressing it scrolls to the first unread post and clears it.
 * "Latest ↓": with the newest post loaded, follow at once; otherwise read the tail first and scroll only once the
 * newest post is shown (a scroll before that lands on the gap marker).
 * A jump to post N (>>N's 移動, a #res-N link on open): N loaded → move to it and focus it at once; N in a gap → ask
 * paging for the window starting at N (thread-ranges.qnt `At`) and move + focus only once N is shown; N past the end
 * this page knows (it opened from the cache, #253) → wait for the stream to bring it, then the same. The move is
 * instant (JMove): a smooth scroll up would read as the reader dragging, end our jump, and the next hold would stop it. The wait ends
 * when N is shown, when its read fails, when the reader scrolls, or when the reader presses a gap button (that press
 * may replace the queued read, so a wait left behind would never end). Both waits (Latest and the jump) end that way.
 * The wait for an arrival also ends on any press: nothing on the page tells of it, so it must not move a reader who acted.
 *
 * The reader is told apart from our scrolls by input events, dispatched as `userScrolled(input)` before that scroll's
 * measurement: a scroll input (wheel, touch, scrolling keys, Tab) cancels our pending jump; a press (click, other
 * keys) does not, unless it drags the page up (a scrollbar drag shows as `leftEnd{up}`).
 *
 * Focus (a11y): a control the reader pressed that disappears must not drop focus to <body>: the badge → the first
 * unread post; Latest (it stays, but the reader asked for the newest) → the newest post; a gap button whose gap
 * closed → the post where the marker was. Never on arrivals, never while the pressed gap button is still there.
 *
 * Mirrors apps/web/src/features/thread/follow.ts 1:1:
 *   Follow variants   <-> FollowState (following{scroll, hold} / reading{seenNo, jump, hold})
 *   (`residual`, the sub-pixel a hold could not scroll, and `held` are not modelled: they never change a variant or
 *    an effect's kind)
 *   focus             <-> FollowState.focus (none | awaitingGap{from, to} | requested{no}); GapsShown(closed) stands
 *                         for gapsShown{gaps} with "no gap overlaps the pressed one" computed
 *   transition()      <-> transition(); onFocus is its focus part
 *   fx()              <-> fx() (following requested -> scrollToEnd; reading requested -> scrollToPost; awaitingLatest
 *                         requested -> loadLatest; awaitingPost requested -> loadPost; hold -> holdPosition; focus -> focusPost)
 *   JAwaitPost / JumpPost / PostShown / PostFailed <-> awaitingPost / jumpPost{where} / postsShown{nos} / postFailed
 *   JAwaitArrival     <-> awaitingArrival (JumpPost.ahead <-> jumpPost{where: 'later'}; the stream brings the post, no effect)
 *   JMove             <-> moveRequested (fx scrollToPost{motion: instant}, or scrollToTop for 先頭へ, then focusPost)
 *                         (`align`, where the move lands, is not modelled: it never changes a variant)
 *                         (the target post is abstract; a jump below post 1 changes nothing and is not modelled)
 *
 * Commands (from the repo root, MISE_EXEC_AUTO_INSTALL=0):
 *   mise exec -- quint typecheck specs/thread-follow.qnt
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=safety --max-samples 10000 --max-steps 30                          # holds
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugNoHold --invariant=noShift --max-samples 10000 --max-steps 30                         # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugHoldArrivalsOnly --invariant=noShift --max-samples 10000 --max-steps 30               # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugNoFollow --invariant=followsAtEnd --max-samples 10000 --max-steps 30                  # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugNoReaim --invariant=landsAtEnd --max-samples 10000 --max-steps 30                   # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugAutoAnytime --invariant=autoReadsOnlyFromReader --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFollowAbove --invariant=staysAbove --max-samples 10000 --max-steps 30                 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugSeenFromLoaded --invariant=unreadCountsArrivals --max-samples 10000 --max-steps 30    # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugJumpBeforeTail --invariant=jumpLandsAfterTail --max-samples 10000 --max-steps 30      # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugLeaveWhileScrolling --invariant=followNotLost --max-samples 10000 --max-steps 30      # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreUserInput --invariant=noShift --max-samples 10000 --max-steps 30                # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugPressCancelsJump --invariant=jumpNotCancelledByPress --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusOnArrival --invariant=focusOnlyWhenAsked --max-samples 10000 --max-steps 30      # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusAnyLatest --invariant=focusOnlyWhenAsked --max-samples 10000 --max-steps 30     # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugFocusWhileGapLeft --invariant=focusOnlyWhenButtonGone --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugJumpIntoGap --invariant=jumpLandsOnPost --max-samples 10000 --max-steps 30           # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugKeepWaitOnGap --invariant=waitHasRead --max-samples 10000 --max-steps 30             # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugSeesEndDropsWait --invariant=jumpWaitKept --max-samples 10000 --max-steps 30         # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugGlideJump --invariant=jumpNotInterrupted --max-samples 10000 --max-steps 30           # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreLater --invariant=arrivalReached --max-samples 10000 --max-steps 30          # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=bugIgnoreUserInput --invariant=arrivalOnlyWhenWanted --max-samples 10000 --max-steps 30 # violated (bug instance)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverReadingUnread --max-samples 10000 --max-steps 30                # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverHeld --max-samples 10000 --max-steps 30                         # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverFollowed --max-samples 10000 --max-steps 30                     # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverJumpedUnread --max-samples 10000 --max-steps 30                 # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverLatestAfterTail --max-samples 10000 --max-steps 30              # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverAutoRead --max-samples 10000 --max-steps 30                     # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverFocusedGap --max-samples 10000 --max-steps 30                   # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverJumpedToGapPost --max-samples 10000 --max-steps 30              # violated by design (witness)
 *   mise exec -- quint run specs/thread-follow.qnt --main=correct --invariant=neverJumpedToArrival --max-samples 10000 --max-steps 30             # violated by design (witness)
 */
module threadFollow {
  /** false models a view that lets a height change above push the reader's place down (no compensation). */
  const HOLD_WHILE_READING: bool
  /** false models a driver that holds only when posts arrive, not when a gap page or a resize changes the height above. */
  const RESIZE_HOLDS: bool
  /** false models a view that does not scroll to the end when posts arrive while the reader is there. */
  const FOLLOW_ON_ARRIVAL: bool
  /** true models a view that scrolls to the end on arrival even while the reader reads above. */
  const FOLLOW_ABOVE: bool
  /** true models a view that starts seenNo at the newest loaded post instead of the thread's end S. */
  const SEEN_FROM_LOADED: bool
  /** true models Latest scrolling to the end before the tail is read. */
  const JUMP_BEFORE_TAIL: bool
  /** false models a view that counts any scroll event short of the end as the reader leaving, even our scroll's. */
  const IGNORE_LEFT_WHILE_SCROLLING: bool
  /** false models a view that keeps its pending jump when the reader scrolls. */
  const USER_INPUT_CANCELS: bool
  /** true models a view that cancels its jump on any press (a click, an unrelated key). */
  const PRESS_CANCELS: bool
  /** false models a view whose scroll to the end ignores height inserted above while it runs (it lands short). */
  const REAIM_ON_LAYOUT: bool
  /** true models a view that moves focus to the newest post whenever posts arrive. */
  const FOCUS_ON_ARRIVAL: bool
  /** true models a view that moves focus to the newest post whenever it becomes loaded, not only after Latest. */
  const FOCUS_ANY_LATEST: bool
  /** true models a view that reads a gap forward whenever its marker is near, even during our own scroll or from above. */
  const AUTO_ANYTIME: bool
  /** true models a view that moves focus after every gap page, not only when the gap closes. */
  const FOCUS_WHILE_GAP_LEFT: bool
  /** true models a jump to a post not loaded that scrolls at once (it lands on the gap marker; the post is not there). */
  const JUMP_INTO_GAP: bool
  /** true models a gap press that leaves a waiting jump (or Latest) waiting for a read the press replaced. */
  const KEEP_WAIT_ON_GAP: bool
  /** true models a view that takes the end sentinel in view (a resize measured at the end) as following, dropping a jump's wait. */
  const SEES_END_DROPS_WAIT: bool
  /** true models a jump to a post that scrolls smoothly (like the badge) instead of moving at once. */
  const GLIDE_JUMP: bool
  /** true models a jump to a post past the known end that does nothing, as if the post did not exist. */
  const IGNORE_LATER: bool

  type Scroll = Idle | Requested | Started
  type Hold = HNone | HRequested
  type Jump = JIdle | JAwaitLatest(bool) | JAwaitPost(bool) | JAwaitArrival | JRequested(int) | JStarted | JMove
  type Follow = Following({ scroll: Scroll, hold: Hold }) | Reading({ seen: int, jump: Jump, hold: Hold, auto: bool })
  type Input = ScrollInput | PressInput
  type Focus = FNone | FAwaitingGap(int) | FRequested(int)
  type Event =
    | SeesEnd
    | LeftEnd({ no: int, up: bool })
    | UserScrolled(Input)
    | PostsArrived
    | LayoutChanged
    | ScrollSettled
    | JumpUnread({ no: int, last: int })
    | JumpLatest({ last: int, loaded: bool })
    | LatestShown(int)
    | LatestFailed
    | GapRequested(int)
    | GapsShown(bool)
    | GapFailed
    /** A gap marker's top came near the viewport; fromBelow: it entered the look-ahead band below the viewport. */
    | GapApproached(bool)
    /** A jump to the target post; loaded: it is in the cache; ahead: past the end this page knows (else it is in a gap). */
    | JumpPost({ last: int, loaded: bool, ahead: bool })
    /** After the commit that made the target post loaded. */
    | PostShown
    | PostFailed
    | Issued
  /** Where the viewport is: the end sentinel in view, or above it. */
  type View = End | Above
  /** Environment: our smooth scroll that has not landed or been cancelled, and where it goes. */
  type Pending = PNone | PEnd | PPost

  /** The thread's end when the page was rendered (the head read's postCount), and the head page's last post. */
  pure val S = 4
  pure val HEAD_END = 2
  pure val MAX_POSTS = 7
  pure val GAP_PAGES = 2
  pure val GAP_FROM = 3
  /** The post a jump points at (abstract: only whether it is loaded matters). */
  pure val TARGET = 3

  var follow: Follow
  var lastNo: int
  var newestLoaded: bool
  var view: View
  var pending: Pending
  var tailPending: bool
  var gapPages: int
  var gapPending: bool
  /** Environment: the target post is loaded; its read (thread-ranges.qnt `At`) is pending. */
  var targetLoaded: bool
  var postPending: bool
  /** Environment: the target post is past the end this page knows; the stream brings it. */
  var targetAhead: bool
  var focus: Focus
  /** Ghosts: arrivals while reading; what the reader read moved; an arrival at the end was not followed. */
  var arrived: int
  var shifted: bool
  var missed: bool
  /** Ghosts: an arrival scrolled a reader above; Latest scrolled before the tail; a press cancelled our jump. */
  var yanked: bool
  var jumpedEarly: bool
  var pressCancelled: bool
  /** Ghost: height was inserted above while our scroll to the end ran, and nothing aimed it at the new end. */
  var landedShort: bool
  /** Ghost: a forward gap read started by itself during our own scroll, a pending Latest, or for a marker reached from above. */
  var autoBad: bool
  /** Ghost (witness): a forward gap read started by itself. */
  var autoRead: bool
  /** Ghost: one of our own scroll events dropped our follow scroll to the end. */
  var followLost: bool
  /** Ghosts: focus moved unasked / while the gap button was still there. */
  var focusUnasked: bool
  var focusWithButton: bool
  /** Ghosts (witnesses). */
  var held: bool
  var followed: bool
  var jumpedUnread: bool
  var latestAfterTail: bool
  var focusedGap: bool
  /** Ghost: a jump scrolled to the target before it was loaded. Ghost (witness): a jump scrolled after its read. */
  var jumpedIntoGap: bool
  var jumpedToGapPost: bool
  /** Ghost: a measurement at the end dropped a jump's wait. */
  var waitLost: bool
  /** Environment: our smooth scroll was started by a post jump (it may go up). Ghost: a hold ran during it. */
  var glideUp: bool
  var glideHeld: bool
  /** Ghosts: the reader jumped to a post still to arrive and has not acted since; it arrived and the view did not move to it. */
  var wanted: bool
  var arrivalMissed: bool
  /** Ghost: the post arrived after the reader had acted, and the view moved to it all the same. */
  var arrivalUnasked: bool
  /** Ghost (witness): a jump moved to its post when it arrived. */
  var jumpedToArrival: bool

  // --- transition() ---
  pure def cancels(i: Input): bool = USER_INPUT_CANCELS and (i != PressInput or PRESS_CANCELS)
  pure def leaves(s: Scroll, up: bool): bool = s == Idle or not(IGNORE_LEFT_WHILE_SCROLLING) or up
  pure def holdsOn(e: Event): bool = HOLD_WHILE_READING and (e == PostsArrived or RESIZE_HOLDS)
  pure def canHold(j: Jump): bool = match j { | JIdle => true | JAwaitLatest(_) => true | JAwaitPost(_) => true | JAwaitArrival => true | JMove => true | _ => false }
  pure def isWaiting(j: Jump): bool = match j { | JAwaitLatest(_) => true | JAwaitPost(_) => true | JAwaitArrival => true | _ => false }
  pure def moveJump: Jump = if (GLIDE_JUMP) JRequested(TARGET) else JMove
  pure def jumpTo(loaded: bool, ahead: bool): Jump = if (loaded or JUMP_INTO_GAP) moveJump else if (ahead) JAwaitArrival else JAwaitPost(false)
  /** The wait for an arrival ends on any input of the reader. */
  pure def endsArrival(j: Jump): bool = j == JAwaitArrival and USER_INPUT_CANCELS
  pure def isScrolling(j: Jump): bool = match j { | JRequested(_) => true | JStarted => true | _ => false }
  pure def following(s: Scroll): Follow = Following({ scroll: s, hold: HNone })
  pure def reading(seen: int, j: Jump): Follow = Reading({ seen: seen, jump: j, hold: HNone, auto: false })

  pure def onFollowing(f: { scroll: Scroll, hold: Hold }, e: Event): Follow = match e {
    | SeesEnd => if (f.scroll == Started) Following({ ...f, scroll: Idle }) else Following(f)
    | LeftEnd(m) => if (leaves(f.scroll, m.up)) reading(m.no, JIdle) else Following(f)
    | UserScrolled(i) => if (cancels(i)) Following({ ...f, scroll: Idle }) else Following(f)
    | PostsArrived => if (FOLLOW_ON_ARRIVAL) Following({ ...f, scroll: Requested }) else Following(f)
    // Height inserted above while our scroll to the end runs (a gap read passing by): aim at the new end again.
    | LayoutChanged => if (f.scroll == Idle) { if (holdsOn(e)) Following({ ...f, hold: HRequested }) else Following(f) } else if (REAIM_ON_LAYOUT) Following({ ...f, scroll: Requested }) else Following(f)
    | ScrollSettled => if (f.scroll == Started) Following({ ...f, scroll: Idle }) else Following(f)
    | JumpUnread(_) => Following(f)
    | JumpLatest(j) => if (j.loaded or JUMP_BEFORE_TAIL) following(Requested) else reading(j.last, JAwaitLatest(false))
    | LatestShown(_) => Following(f)
    | LatestFailed => Following(f)
    | GapRequested(_) => Following(f)
    | GapsShown(_) => Following(f)
    | GapFailed => Following(f)
    | GapApproached(_) => Following(f)
    | JumpPost(j) => if (j.ahead and IGNORE_LATER) Following(f) else reading(j.last, jumpTo(j.loaded, j.ahead))
    | PostShown => Following(f)
    | PostFailed => Following(f)
    | Issued => Following({ scroll: if (f.scroll == Requested) Started else f.scroll, hold: HNone })
  }

  pure def onReading(r: { seen: int, jump: Jump, hold: Hold, auto: bool }, e: Event): Follow = match e {
    // A jump from the end waits there for its read: the end in view is not the reader coming back.
    | SeesEnd => match r.jump { | JAwaitPost(_) => if (SEES_END_DROPS_WAIT) following(Idle) else Reading(r) | JAwaitArrival => if (SEES_END_DROPS_WAIT) following(Idle) else Reading(r) | _ => following(Idle) }
    // Up while our scroll down runs is the reader (a scrollbar drag); a pending tail read is not a scroll (a hold may move up).
    | LeftEnd(m) => if (m.up and isScrolling(r.jump)) Reading({ ...r, jump: JIdle }) else Reading(r)
    | UserScrolled(i) => if (cancels(i) or endsArrival(r.jump)) Reading({ ...r, jump: JIdle }) else Reading(r)
    | PostsArrived => if (FOLLOW_ABOVE) following(Requested) else if (canHold(r.jump) and holdsOn(e)) Reading({ ...r, hold: HRequested }) else Reading(r)
    | LayoutChanged => if (canHold(r.jump) and holdsOn(e)) Reading({ ...r, hold: HRequested }) else Reading(r)
    | ScrollSettled => if (r.jump == JStarted) Reading({ ...r, jump: JIdle }) else Reading(r)
    | JumpUnread(j) => reading(j.last, JRequested(j.no))
    | JumpLatest(j) => if (j.loaded or JUMP_BEFORE_TAIL) following(Requested) else Reading({ ...r, jump: JAwaitLatest(false) })
    | LatestShown(_) => match r.jump { | JAwaitLatest(_) => following(Requested) | _ => Reading(r) }
    | LatestFailed => match r.jump { | JAwaitLatest(_) => Reading({ ...r, jump: JIdle }) | _ => Reading(r) }
    // The press may replace the read a wait is for (paging keeps the newest press): the wait ends here.
    | GapRequested(_) => if (isWaiting(r.jump) and not(KEEP_WAIT_ON_GAP)) Reading({ ...r, jump: JIdle }) else Reading(r)
    | GapsShown(_) => Reading(r)
    | GapFailed => Reading(r)
    // Only the reader scrolling down onto a marker reads on by itself: not our scroll, not a marker already on screen.
    | GapApproached(fromBelow) => if (AUTO_ANYTIME or (fromBelow and r.jump == JIdle)) Reading({ ...r, auto: true }) else Reading(r)
    | JumpPost(j) => if (j.ahead and IGNORE_LATER) Reading(r) else Reading({ ...r, jump: jumpTo(j.loaded, j.ahead) })
    | PostShown => match r.jump { | JAwaitPost(_) => Reading({ ...r, jump: moveJump }) | JAwaitArrival => Reading({ ...r, jump: moveJump }) | _ => Reading(r) }
    | PostFailed => match r.jump { | JAwaitPost(_) => Reading({ ...r, jump: JIdle }) | _ => Reading(r) }
    | Issued => Reading({ ...r, hold: HNone, auto: false, jump: match r.jump { | JRequested(_) => JStarted | JAwaitLatest(_) => JAwaitLatest(true) | JAwaitPost(_) => JAwaitPost(true) | JMove => JIdle | _ => r.jump } })
  }

  pure def transition(f: Follow, e: Event): Follow = match f {
    | Following(s) => onFollowing(s, e)
    | Reading(r) => onReading(r, e)
  }

  /** The focus part of transition(): kept by both variants. */
  pure def onFocus(fl: Follow, f: Focus, e: Event): Focus = match e {
    | JumpUnread(j) => FRequested(j.no)
    | JumpLatest(j) => if (j.loaded or JUMP_BEFORE_TAIL) FRequested(j.last) else f
    | LatestShown(no) => if (isAwaitingLatest(fl) or FOCUS_ANY_LATEST) FRequested(no) else f
    | PostsArrived => if (FOCUS_ON_ARRIVAL) FRequested(0) else f
    | GapRequested(from) => FAwaitingGap(from)
    | GapsShown(closed) => match f { | FAwaitingGap(from) => if (closed or FOCUS_WHILE_GAP_LEFT) FRequested(from) else FNone | _ => f }
    | GapFailed => match f { | FAwaitingGap(_) => FNone | _ => f }
    | JumpPost(j) => if (j.loaded or JUMP_INTO_GAP) FRequested(TARGET) else f
    | PostShown => if (isAwaitingPost(fl)) FRequested(TARGET) else f
    | Issued => match f { | FRequested(_) => FNone | _ => f }
    | _ => f
  }

  // --- fx() ---
  pure def wantsScrollToEnd(f: Follow): bool = match f { | Following(s) => s.scroll == Requested | Reading(_) => false }
  pure def wantsScrollToPost(f: Follow): bool = match f { | Reading(r) => match r.jump { | JRequested(_) => true | _ => false } | Following(_) => false }
  pure def wantsLatest(f: Follow): bool = match f { | Reading(r) => r.jump == JAwaitLatest(false) | Following(_) => false }
  pure def wantsMove(f: Follow): bool = match f { | Reading(r) => r.jump == JMove | Following(_) => false }
  pure def wantsPost(f: Follow): bool = match f { | Reading(r) => r.jump == JAwaitPost(false) | Following(_) => false }
  pure def wantsAutoRead(f: Follow): bool = match f { | Following(_) => false | Reading(r) => r.auto }
  pure def wantsHold(f: Follow): bool = match f { | Following(s) => s.hold == HRequested | Reading(r) => r.hold == HRequested }
  pure def wantsFocus(f: Focus): bool = match f { | FRequested(_) => true | _ => false }
  pure def wantsAny(f: Follow, fo: Focus): bool = wantsScrollToEnd(f) or wantsScrollToPost(f) or wantsMove(f) or wantsLatest(f) or wantsPost(f) or wantsHold(f) or wantsAutoRead(f) or wantsFocus(fo)

  pure def unread(f: Follow, last: int): int = match f { | Following(_) => 0 | Reading(r) => last - r.seen }
  pure def isReading(f: Follow): bool = match f { | Following(_) => false | Reading(_) => true }
  pure def isAwaitingLatest(f: Follow): bool = match f { | Reading(r) => match r.jump { | JAwaitLatest(_) => true | _ => false } | Following(_) => false }
  pure def isAwaitingPost(f: Follow): bool = match f { | Reading(r) => match r.jump { | JAwaitPost(_) => true | JAwaitArrival => true | _ => false } | Following(_) => false }

  /** The driver: transition, fx, then `issued` when fx produced effects (createDriver). */
  pure def drive(f: Follow, fo: Focus, e: Event): (Follow, Focus) = {
    val nf = transition(f, e)
    val nfo = onFocus(f, fo, e)
    if (wantsAny(nf, nfo)) (transition(nf, Issued), onFocus(nf, nfo, Issued)) else (nf, nfo)
  }

  def arrivedAfter(f: Follow, extra: int): int = if (isReading(f)) arrived + extra else 0

  /** Our smooth scroll after a dispatch: issued requests have become Started; anything else stopped it. */
  pure def pendingOf(f: Follow): Pending = match f {
    | Following(s) => if (s.scroll == Started) PEnd else PNone
    | Reading(r) => if (r.jump == JStarted) PPost else PNone
  }

  action keepGhosts = all {
    shifted' = shifted, missed' = missed, yanked' = yanked, jumpedEarly' = jumpedEarly, pressCancelled' = pressCancelled, followLost' = followLost, landedShort' = landedShort, autoBad' = autoBad, autoRead' = autoRead,
    focusUnasked' = focusUnasked, focusWithButton' = focusWithButton,
    held' = held, followed' = followed, jumpedUnread' = jumpedUnread, latestAfterTail' = latestAfterTail, focusedGap' = focusedGap,
    jumpedIntoGap' = jumpedIntoGap, jumpedToGapPost' = jumpedToGapPost, waitLost' = waitLost, glideHeld' = glideHeld,
  }
  action keepTarget = all { targetLoaded' = targetLoaded, postPending' = postPending, targetAhead' = targetAhead }
  action keepArrival = all { arrivalMissed' = arrivalMissed, arrivalUnasked' = arrivalUnasked, jumpedToArrival' = jumpedToArrival }
  action keepEnv = all { tailPending' = tailPending, gapPages' = gapPages, gapPending' = gapPending, keepTarget }

  action initRest = all {
    pending' = PNone, tailPending' = false, gapPending' = false, focus' = FNone, arrived' = 0,
    shifted' = false, missed' = false, yanked' = false, jumpedEarly' = false, pressCancelled' = false, followLost' = false, landedShort' = false, autoBad' = false, autoRead' = false,
    focusUnasked' = false, focusWithButton' = false,
    held' = false, followed' = false, jumpedUnread' = false, latestAfterTail' = false, focusedGap' = false,
    jumpedIntoGap' = false, jumpedToGapPost' = false, waitLost' = false, glideUp' = false, glideHeld' = false, postPending' = false,
    wanted' = false, arrivalMissed' = false, arrivalUnasked' = false, jumpedToArrival' = false,
  }

  /** The page opens at >>1: the newest post is loaded only when the thread fits the head page. */
  action init = any {
    all {
      follow' = reading(if (SEEN_FROM_LOADED) HEAD_END else S, JIdle), lastNo' = S, newestLoaded' = false, view' = Above,
      gapPages' = GAP_PAGES, targetLoaded' = false, nondet ahead = oneOf(Set(true, false)) targetAhead' = ahead, initRest,
    },
    all { follow' = following(Idle), lastNo' = S, newestLoaded' = true, view' = End, gapPages' = 0, targetLoaded' = true, targetAhead' = false, initRest },
    // Opened from the cache at a link to a post that is still to arrive.
    all { follow' = following(Idle), lastNo' = S, newestLoaded' = true, view' = End, gapPages' = 0, targetLoaded' = false, targetAhead' = true, initRest },
  }

  /** Runs one dispatch and records what its effects did to the page. */
  action dispatch(e: Event, nextView: View, nextLast: int, nextLoaded: bool): bool = {
    val r = drive(follow, focus, e)
    val nf = r._1
    val endScroll = wantsScrollToEnd(transition(follow, e))
    val p = pendingOf(nf)
    val postScroll = wantsScrollToPost(transition(follow, e)) or wantsMove(transition(follow, e))
    val postJump = match e { | JumpPost(_) => true | PostShown => true | _ => false }
    all {
      glideUp' = (p == PPost and (glideUp or (postJump and postScroll))),
      glideHeld' = (glideHeld or (e == LayoutChanged and pending == PPost and wantsHold(transition(follow, e)))),
      jumpedIntoGap' = (jumpedIntoGap or (postScroll and not(targetLoaded) and match e { | JumpPost(_) => true | _ => false })),
      jumpedToGapPost' = (jumpedToGapPost or (postScroll and e == PostShown)),
      waitLost' = (waitLost or (e == SeesEnd and isAwaitingPost(follow) and not(isAwaitingPost(nf)))),
      wanted' = match e { | JumpPost(j) => j.ahead | UserScrolled(_) => false | JumpUnread(_) => false | JumpLatest(_) => false | GapRequested(_) => false | _ => wanted },
      keepArrival,
      follow' = nf,
      focus' = r._2,
      pending' = p,
      lastNo' = nextLast,
      newestLoaded' = nextLoaded,
      view' = nextView,
      arrived' = match e { | JumpUnread(_) => 0 | _ => arrivedAfter(nf, nextLast - lastNo) },
      yanked' = (yanked or (endScroll and view == Above and pending == PNone and e == PostsArrived)),
      jumpedEarly' = (jumpedEarly or (endScroll and not(nextLoaded))),
      latestAfterTail' = (latestAfterTail or (endScroll and isAwaitingLatest(follow))),
      followed' = (followed or (endScroll and e == PostsArrived)),
      pressCancelled' = (pressCancelled or (e == UserScrolled(PressInput) and pending != PNone and p == PNone)),
      followLost' = (followLost or (pending == PEnd and p == PNone and e == LeftEnd({ no: lastNo, up: false }))),
      autoRead' = (autoRead or wantsAutoRead(transition(follow, e))),
      autoBad' = (autoBad or (wantsAutoRead(transition(follow, e)) and (pending != PNone or isAwaitingLatest(follow) or e == GapApproached(false)))),
      landedShort' = (landedShort or (e == LayoutChanged and pending == PEnd and not(wantsScrollToEnd(transition(follow, e))))),
      focusUnasked' = (focusUnasked or ((e == PostsArrived or (e == LatestShown(nextLast) and not(isAwaitingLatest(follow)))) and wantsFocus(onFocus(follow, focus, e)))),
    }
  }

  /** A pull lands: one post appended at the bottom (after any gap), so the newest post is loaded. */
  action postsArrive = all {
    lastNo < MAX_POSTS,
    newestLoaded,
    val r = drive(follow, focus, PostsArrived)
    val endScroll = wantsScrollToEnd(transition(follow, PostsArrived))
    all {
      dispatch(PostsArrived, if (view == End and not(endScroll)) Above else view, lastNo + 1, true),
      // A reader who asked to jump away from the end (reading at the end) is not followed back to it.
      missed' = (missed or (view == End and not(isReading(follow)) and not(endScroll))),
      held' = (held or wantsHold(transition(follow, PostsArrived))),
      shifted' = shifted, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
      keepEnv,
    },
  }

  /**
   * A pull lands while the newest post was not loaded (a trailing gap): the post is appended after the gap marker and
   * the newest post is now loaded, so the layout effect also dispatches latestShown. Only a pending Latest acts on it.
   * (Its postsArrived only holds a reading reader's place, which an append below never moves: not modelled here.)
   */
  action postsArriveAfterGap = all {
    lastNo < MAX_POSTS,
    not(newestLoaded),
    dispatch(LatestShown(lastNo + 1), view, lastNo + 1, true),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /** The height above the viewport changes: a post above resized or replaced by the deleted notice (ResizeObserver). */
  action postAboveResized = all {
    val holds = wantsHold(transition(follow, LayoutChanged))
    all {
      dispatch(LayoutChanged, view, lastNo, newestLoaded),
      shifted' = (shifted or (not(holds) and pending == PNone)),
      held' = (held or holds),
      missed' = missed, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
      keepEnv,
    },
  }

  /** A smooth-scroll step short of its target fires a scroll event (moving down). */
  action scrollStep = all {
    pending != PNone,
    dispatch(LeftEnd({ no: lastNo, up: false }), Above, lastNo, newestLoaded),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /** Our scroll to the end lands on the end sentinel. */
  action scrollLandsAtEnd = all {
    pending == PEnd,
    newestLoaded,
    dispatch(SeesEnd, End, lastNo, newestLoaded),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /** Our scroll to the first unread post lands (scrollend). */
  action scrollLandsOnPost = all {
    pending == PPost,
    dispatch(ScrollSettled, Above, lastNo, newestLoaded),
    jumpedUnread' = true,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, focusedGap' = focusedGap,
    keepEnv,
  }

  /** The reader scrolls (wheel / touch / keys) and ends up above the end; `up` when they scrolled up. */
  action userScrollsAbove(up: bool): bool = all {
    val f = transition(follow, UserScrolled(ScrollInput))
    val r = drive(f, onFocus(follow, focus, UserScrolled(ScrollInput)), LeftEnd({ no: lastNo, up: up }))
    all {
      follow' = r._1, focus' = r._2, pending' = PNone, glideUp' = false,
      arrived' = arrivedAfter(r._1, 0),
      lastNo' = lastNo, newestLoaded' = newestLoaded, view' = Above,
    },
    keepGhosts, keepEnv, keepArrival, wanted' = false,
  }

  action userScrollsToEnd = all {
    newestLoaded,
    val f = transition(follow, UserScrolled(ScrollInput))
    val r = drive(f, focus, SeesEnd)
    all {
      follow' = r._1, focus' = r._2, pending' = pendingOf(r._1), arrived' = arrivedAfter(r._1, 0), glideUp' = (glideUp and pendingOf(r._1) == PPost),
      lastNo' = lastNo, newestLoaded' = newestLoaded, view' = End,
    },
    keepGhosts, keepEnv, keepArrival, wanted' = false,
  }

  /** A click or an unrelated key: no scroll of its own, so our smooth scroll keeps going. */
  action userPresses = all {
    dispatch(UserScrolled(PressInput), view, lastNo, newestLoaded),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /** The reader drags the scrollbar up mid-anything: a press, then a scroll event moving up (it ends our scroll). */
  action userDragsUp = all {
    val f = transition(follow, UserScrolled(PressInput))
    val r = drive(f, focus, LeftEnd({ no: lastNo, up: true }))
    all {
      follow' = r._1, focus' = r._2, pending' = PNone, glideUp' = false, arrived' = arrivedAfter(r._1, 0),
      lastNo' = lastNo, newestLoaded' = newestLoaded, view' = Above,
    },
    keepGhosts, keepEnv, keepArrival, wanted' = false,
  }

  /** The badge (shown while it counts something): scroll to the first unread post, focus it, clear the count. */
  action pressBadge = all {
    unread(follow, lastNo) > 0,
    val seen = match follow { | Reading(r) => r.seen | Following(_) => lastNo }
    dispatch(JumpUnread({ no: seen + 1, last: lastNo }), view, lastNo, newestLoaded),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /** Latest: loaded says whether the newest post is in the cache; otherwise fx asks for the tail (loadLatest). */
  action pressLatest = all {
    dispatch(JumpLatest({ last: lastNo, loaded: newestLoaded }), view, lastNo, newestLoaded),
    tailPending' = (tailPending or wantsLatest(transition(follow, JumpLatest({ last: lastNo, loaded: newestLoaded })))),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    gapPages' = gapPages, gapPending' = gapPending, keepTarget,
  }

  /**
   * The tail read is committed below the reader (no shift above); the layout effect sees the newest post loaded and
   * dispatches latestShown.
   */
  action tailLoads = all {
    tailPending,
    dispatch(LatestShown(lastNo), view, lastNo, true),
    tailPending' = false,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    gapPages' = gapPages, gapPending' = gapPending, keepTarget,
  }

  action tailFails = all {
    tailPending,
    dispatch(LatestFailed, view, lastNo, newestLoaded),
    tailPending' = false,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    gapPages' = gapPages, gapPending' = gapPending, keepTarget,
  }

  /** The reader presses a gap marker's button. */
  /** The press is queued in paging (thread-ranges.qnt) and may replace a queued tail or jump read (`replaces`). */
  action pressGap(replaces: bool): bool = all {
    gapPages > 0,
    not(gapPending),
    dispatch(GapRequested(GAP_FROM), view, lastNo, newestLoaded),
    gapPending' = true,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    tailPending' = (tailPending and not(replaces)), postPending' = (postPending and not(replaces)), targetLoaded' = targetLoaded, targetAhead' = targetAhead, gapPages' = gapPages,
  }

  /**
   * A gap page is committed. For a reader below the gap it is height inserted above (layoutChanged before paint);
   * then the layout effect dispatches gapsShown(closed).
   */
  action gapLoads = all {
    gapPending,
    val left = gapPages - 1
    val holds = wantsHold(transition(follow, LayoutChanged))
    val mid = drive(follow, focus, LayoutChanged)
    val r = drive(mid._1, mid._2, GapsShown(left == 0))
    all {
      follow' = r._1, focus' = r._2,
      pending' = pending, glideUp' = glideUp, glideHeld' = (glideHeld or (pending == PPost and holds)),
      lastNo' = lastNo, newestLoaded' = newestLoaded, view' = view,
      arrived' = arrivedAfter(r._1, 0),
      shifted' = (shifted or (view == End and not(holds) and pending == PNone)),
      held' = (held or holds),
      focusWithButton' = (focusWithButton or (wantsFocus(onFocus(mid._1, mid._2, GapsShown(left == 0))) and left > 0)),
      focusedGap' = (focusedGap or wantsFocus(onFocus(mid._1, mid._2, GapsShown(left == 0)))),
      gapPages' = left, gapPending' = false, tailPending' = tailPending,
      missed' = missed, yanked' = yanked, jumpedEarly' = jumpedEarly, pressCancelled' = pressCancelled, followLost' = followLost, landedShort' = landedShort, autoBad' = autoBad, autoRead' = autoRead,
      focusUnasked' = focusUnasked, followed' = followed, jumpedUnread' = jumpedUnread, latestAfterTail' = latestAfterTail,
      jumpedIntoGap' = jumpedIntoGap, jumpedToGapPost' = jumpedToGapPost, waitLost' = waitLost, keepTarget, keepArrival, wanted' = wanted,
    },
  }

  action gapFails = all {
    gapPending,
    dispatch(GapFailed, view, lastNo, newestLoaded),
    gapPending' = false,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    tailPending' = tailPending, gapPages' = gapPages, keepTarget,
  }

  /**
   * A gap marker's top comes near the viewport (IntersectionObserver): from below while scrolling down (or our scroll
   * passing it), or already on screen (a commit, a hold, the reader coming up from the tail). fx(readGap) asks paging
   * for the next page forward (thread-ranges.qnt); here only whether it may start matters.
   */
  action markerApproaches(fromBelow: bool): bool = all {
    gapPages > 0,
    dispatch(GapApproached(fromBelow), view, lastNo, newestLoaded),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /** A jump to the target post (>>N's 移動, or a #res-N link on open); fx asks paging for its window when not loaded. */
  action pressJumpPost = all {
    dispatch(JumpPost({ last: lastNo, loaded: targetLoaded, ahead: targetAhead }), view, lastNo, newestLoaded),
    postPending' = (postPending or wantsPost(transition(follow, JumpPost({ last: lastNo, loaded: targetLoaded, ahead: targetAhead })))),
    targetLoaded' = targetLoaded, targetAhead' = targetAhead,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    tailPending' = tailPending, gapPages' = gapPages, gapPending' = gapPending,
  }

  /** The jump's read is committed (height inserted above a reader below it: layoutChanged), then postsShown. */
  action postLoads = all {
    postPending,
    val holds = wantsHold(transition(follow, LayoutChanged))
    val mid = drive(follow, focus, LayoutChanged)
    val r = drive(mid._1, mid._2, PostShown)
    all {
      follow' = r._1, focus' = r._2, pending' = pendingOf(r._1),
      glideUp' = (pendingOf(r._1) == PPost and (glideUp or wantsScrollToPost(transition(mid._1, PostShown)))),
      glideHeld' = (glideHeld or (pending == PPost and holds)),
      lastNo' = lastNo, newestLoaded' = newestLoaded, view' = view,
      arrived' = arrivedAfter(r._1, 0),
      shifted' = (shifted or (view == End and not(holds) and pending == PNone)),
      held' = (held or holds),
      jumpedToGapPost' = (jumpedToGapPost or wantsScrollToPost(transition(mid._1, PostShown)) or wantsMove(transition(mid._1, PostShown))),
      targetLoaded' = true, postPending' = false, targetAhead' = targetAhead, keepArrival, wanted' = wanted,
      missed' = missed, yanked' = yanked, jumpedEarly' = jumpedEarly, pressCancelled' = pressCancelled, followLost' = followLost, landedShort' = landedShort, autoBad' = autoBad, autoRead' = autoRead,
      focusUnasked' = focusUnasked, followed' = followed, jumpedUnread' = jumpedUnread, latestAfterTail' = latestAfterTail,
      focusWithButton' = focusWithButton, focusedGap' = focusedGap, jumpedIntoGap' = jumpedIntoGap, waitLost' = waitLost,
      tailPending' = tailPending, gapPages' = gapPages, gapPending' = gapPending,
    },
  }

  /** The stream brings the target post: postsArrived, then postsShown in the same commit. */
  action targetArrives = all {
    lastNo < MAX_POSTS,
    newestLoaded,
    targetAhead,
    val arrival = transition(follow, PostsArrived)
    val mid = drive(follow, focus, PostsArrived)
    val moves = wantsMove(transition(mid._1, PostShown)) or wantsScrollToPost(transition(mid._1, PostShown))
    val r = drive(mid._1, mid._2, PostShown)
    all {
      follow' = r._1, focus' = r._2, pending' = pendingOf(r._1),
      glideUp' = (pendingOf(r._1) == PPost and (glideUp or wantsScrollToPost(transition(mid._1, PostShown)))),
      lastNo' = lastNo + 1, newestLoaded' = true, view' = if (view == End and not(wantsScrollToEnd(arrival))) Above else view,
      arrived' = arrivedAfter(r._1, 1),
      targetLoaded' = true, targetAhead' = false, postPending' = postPending,
      wanted' = false,
      arrivalMissed' = (arrivalMissed or (wanted and not(moves))),
      arrivalUnasked' = (arrivalUnasked or (moves and not(wanted))),
      jumpedToArrival' = (jumpedToArrival or (wanted and moves)),
      tailPending' = tailPending, gapPages' = gapPages, gapPending' = gapPending,
    },
    keepGhosts,
  }

  action postFails = all {
    postPending,
    dispatch(PostFailed, view, lastNo, newestLoaded),
    postPending' = false, targetLoaded' = targetLoaded, targetAhead' = targetAhead,
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    tailPending' = tailPending, gapPages' = gapPages, gapPending' = gapPending,
  }

  /** A resize (or any scroll event) measured with the end sentinel in view and the newest post loaded. */
  action endMeasured = all {
    view == End,
    newestLoaded,
    dispatch(SeesEnd, End, lastNo, newestLoaded),
    missed' = missed, shifted' = shifted, held' = held, focusWithButton' = focusWithButton, jumpedUnread' = jumpedUnread, focusedGap' = focusedGap,
    keepEnv,
  }

  /**
   * A step of our smooth scroll to a post above (a post jump's glide) fires a scroll event moving up: the view takes it
   * for the reader dragging and ends the jump, but the browser's scroll goes on.
   */
  action scrollStepUp = all {
    pending == PPost,
    glideUp,
    val r = drive(follow, focus, LeftEnd({ no: lastNo, up: true }))
    all {
      follow' = r._1, focus' = r._2, pending' = pending, glideUp' = glideUp, arrived' = arrivedAfter(r._1, 0),
      lastNo' = lastNo, newestLoaded' = newestLoaded, view' = Above,
    },
    keepGhosts, keepEnv, keepArrival, wanted' = wanted,
  }

  action step = any {
    markerApproaches(true), markerApproaches(false),
    postsArrive, postsArriveAfterGap, postAboveResized, scrollStep, scrollLandsAtEnd, scrollLandsOnPost,
    userScrollsAbove(true), userScrollsAbove(false), userScrollsToEnd, userPresses, userDragsUp,
    pressBadge, pressLatest, tailLoads, tailFails, pressGap(true), pressGap(false), gapLoads, gapFails,
    pressJumpPost, postLoads, postFails, targetArrives, endMeasured, scrollStepUp,
  }

  // --- invariants ---
  /** What a reader is reading never moves when the height above it changes. */
  val noShift = not(shifted)
  /** A reader at the end sees an arrival: the view scrolls to it (no badge, no missed post). */
  val followsAtEnd = not(missed)
  /** Our own scroll events never drop our follow scroll to the end. */
  val followNotLost = not(followLost)
  /** Our scroll to the end lands at the end even when height is inserted above while it runs. */
  val landsAtEnd = not(landedShort)
  /** A forward gap read starts by itself only when the reader scrolls down onto the marker (bounded: one per approach). */
  val autoReadsOnlyFromReader = not(autoBad)
  /** A reader above the end is never scrolled away by an arrival. */
  val staysAbove = not(yanked)
  /** The badge counts exactly the posts that arrived while the reader was above the end, and 0 at the end. */
  val unreadCountsArrivals = unread(follow, lastNo) == arrived
  /** Latest never scrolls before the newest post is loaded (it would land on the gap marker). */
  val jumpLandsAfterTail = not(jumpedEarly)
  /** A press that is not a scroll never cancels our jump. */
  val jumpNotCancelledByPress = not(pressCancelled)
  /** Following means the newest post is loaded. */
  val followingHasNewest = isReading(follow) or newestLoaded
  /** Effects run once per request: hold, focus, load. */
  val holdRunsOnce = not(wantsHold(follow))
  val focusRunsOnce = not(wantsFocus(focus))
  val latestRunsOnce = not(wantsLatest(follow))
  val postRunsOnce = not(wantsPost(follow))
  /** A jump's wait ends only when its post is shown, its read fails, or the reader acts (never by a measurement). */
  val jumpWaitKept = not(waitLost)
  /** No hold runs while our smooth scroll to a post is still moving (a hold's instant scroll would stop it short). */
  val jumpNotInterrupted = not(glideHeld)
  /** A jump scrolls to its post only once the post is loaded (never onto the gap marker where it would be). */
  val jumpLandsOnPost = not(jumpedIntoGap)
  /** A waiting jump (or Latest) always has its read pending: a wait never outlives the read it waits for. */
  val waitHasRead = match follow {
    | Following(_) => true
    | Reading(r) => match r.jump { | JAwaitPost(_) => postPending | JAwaitLatest(_) => tailPending | JAwaitArrival => targetAhead | _ => true }
  }
  /** A link to a post still to arrive lands on it when it arrives, unless the reader acted in between. */
  val arrivalReached = not(arrivalMissed)
  /** The arrival never moves a reader who acted after following the link. */
  val arrivalOnlyWhenWanted = not(arrivalUnasked)
  /** Focus moves only after the reader pressed a control, never because posts arrived. */
  val focusOnlyWhenAsked = not(focusUnasked)
  /** Focus leaves a gap button only when the button is gone (the gap closed). */
  val focusOnlyWhenButtonGone = not(focusWithButton)
  val safety = noShift and followsAtEnd and followNotLost and landsAtEnd and autoReadsOnlyFromReader and staysAbove and unreadCountsArrivals and jumpLandsAfterTail and jumpNotCancelledByPress and followingHasNewest and holdRunsOnce and focusRunsOnce and latestRunsOnce and focusOnlyWhenAsked and focusOnlyWhenButtonGone and autoRunsOnce and postRunsOnce and jumpLandsOnPost and waitHasRead and jumpWaitKept and jumpNotInterrupted and arrivalReached and arrivalOnlyWhenWanted

  // --- reachability witnesses (violated by design) ---
  val neverReadingUnread = not(isReading(follow) and unread(follow, lastNo) > 0)
  val neverHeld = not(held)
  val neverFollowed = not(followed)
  val neverJumpedUnread = not(jumpedUnread)
  val neverLatestAfterTail = not(latestAfterTail)
  val neverFocusedGap = not(focusedGap)
  val neverAutoRead = not(autoRead)
  val neverJumpedToGapPost = not(jumpedToGapPost)
  val neverJumpedToArrival = not(jumpedToArrival)
  val autoRunsOnce = not(wantsAutoRead(follow))
}

module correct {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugNoHold {
  import threadFollow(HOLD_WHILE_READING = false, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugHoldArrivalsOnly {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = false, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugNoFollow {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = false, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugFollowAbove {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = true, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugSeenFromLoaded {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = true, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugJumpBeforeTail {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = true, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugLeaveWhileScrolling {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = false, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugIgnoreUserInput {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = false, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugPressCancelsJump {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = true, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugFocusOnArrival {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = true, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugFocusWhileGapLeft {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = true, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugFocusAnyLatest {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = true, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugNoReaim {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = false, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugAutoAnytime {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = true, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugJumpIntoGap {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = true, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugKeepWaitOnGap {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = true, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugSeesEndDropsWait {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = true, GLIDE_JUMP = false, IGNORE_LATER = false).*
}

module bugGlideJump {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = true, IGNORE_LATER = false).*
}

module bugIgnoreLater {
  import threadFollow(HOLD_WHILE_READING = true, RESIZE_HOLDS = true, FOLLOW_ON_ARRIVAL = true, REAIM_ON_LAYOUT = true, FOLLOW_ABOVE = false, SEEN_FROM_LOADED = false, JUMP_BEFORE_TAIL = false, IGNORE_LEFT_WHILE_SCROLLING = true, USER_INPUT_CANCELS = true, PRESS_CANCELS = false, FOCUS_ON_ARRIVAL = false, FOCUS_ANY_LATEST = false, AUTO_ANYTIME = false, FOCUS_WHILE_GAP_LEFT = false, JUMP_INTO_GAP = false, KEEP_WAIT_ON_GAP = false, SEES_END_DROPS_WAIT = false, GLIDE_JUMP = false, IGNORE_LATER = true).*
}
