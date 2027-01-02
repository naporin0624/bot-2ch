// Oldest post first (2ch order): at the end of the thread new posts are followed; above it the view holds the
// reader's place through any layout change above and a sticky "▼ N new posts" badge counts the arrivals (design spec §9).
// Mirrors specs/thread-follow.qnt. The driver dispatches userScrolled on reader input, then seesEnd / leftEnd measured
// on the end sentinel on each scroll event and list resize. It runs fx(state), then dispatches `issued`. A jump to a
// post not loaded (>>N's Go to post, #res-N on open) waits for its read (paging `post`), or for the stream when the
// post is past the end this page knows, before it scrolls.

export type FollowScroll = 'idle' | 'requested' | 'started';

/** Where a jump to a post lands: the post at the top of the viewport, or the top of the page (先頭へ, which focuses post 1). */
export type JumpAlign = 'post' | 'page';

/** awaitingGap: a gap button was pressed and its read is not shown yet; requested: focus post `no` once. */
export type FollowFocus = { readonly kind: 'none' } | { readonly kind: 'awaitingGap'; readonly from: number; readonly to: number } | { readonly kind: 'requested'; readonly no: number };

/** requested: the height above the reader changed (posts, a gap page, a resize); keep their place once. */
export type FollowHold = { readonly kind: 'none' } | { readonly kind: 'requested' };

/**
 * awaitingLatest: Latest is reading the tail; awaitingPost: a jump is reading the window from post `no` (load:
 * requested until fx ran it); awaitingArrival: a jump waits for the stream to bring post `no`; requested / started: our
 * smooth scroll to a post (the badge); moveRequested: a jump's instant move to a post (a smooth scroll up would read as
 * the reader dragging, and a hold would stop it).
 */
export type ReadingJump =
  | { readonly kind: 'idle' }
  | { readonly kind: 'awaitingLatest'; readonly load: 'requested' | 'issued' }
  | { readonly kind: 'awaitingPost'; readonly no: number; readonly align: JumpAlign; readonly load: 'requested' | 'issued' }
  | { readonly kind: 'awaitingArrival'; readonly no: number; readonly align: JumpAlign }
  | { readonly kind: 'moveRequested'; readonly no: number; readonly align: JumpAlign }
  | { readonly kind: 'requested'; readonly no: number }
  | { readonly kind: 'started' };

/** requested: the reader scrolled down onto a gap marker; read the next page forward once. */
export type FollowAutoRead = { readonly kind: 'none' } | { readonly kind: 'requested'; readonly to: number };

/** What a reader input does: scrolls (wheel, touch, scrolling keys, Tab), or not (a click, other keys). */
export type ReaderInput = 'scroll' | 'press';

/** residual: the sub-pixel the last hold could not scroll (the window scrolls by whole pixels); the next hold adds it. */
export type FollowState =
  | { readonly kind: 'following'; readonly scroll: FollowScroll; readonly hold: FollowHold; readonly residual: number; readonly focus: FollowFocus }
  | {
      readonly kind: 'reading';
      readonly seenNo: number;
      readonly jump: ReadingJump;
      readonly hold: FollowHold;
      readonly residual: number;
      readonly autoRead: FollowAutoRead;
      readonly focus: FollowFocus;
    };

export type FollowGap = { readonly from: number; readonly to: number };

export type FollowEvent =
  /** The end sentinel is in view with the newest post loaded. */
  | { readonly kind: 'seesEnd' }
  /** `lastNo` is the newest post when the reader left the end; `up`: the page moved up since the last one. */
  | { readonly kind: 'leftEnd'; readonly lastNo: number; readonly up: boolean }
  | { readonly kind: 'userScrolled'; readonly input: ReaderInput }
  /** Dispatched before paint after a commit that adds posts at the end. */
  | { readonly kind: 'postsArrived' }
  /** Dispatched before paint after a commit that inserts a range read, and on a list resize. */
  | { readonly kind: 'layoutChanged' }
  /** The hold ran: what it asked for minus what the window scrolled. */
  | { readonly kind: 'held'; readonly residual: number }
  /** scrollend: our smooth scroll (or the reader's) came to rest. */
  | { readonly kind: 'scrollSettled' }
  /** The badge was pressed: `no` is the first unread loaded post, `lastNo` the newest. */
  | { readonly kind: 'jumpUnread'; readonly no: number; readonly lastNo: number }
  /** Latest was pressed; `loaded`: the newest post is in the cache. */
  | { readonly kind: 'jumpLatest'; readonly lastNo: number; readonly loaded: boolean }
  /** After the commit that made the newest post loaded (a tail read, a pull, a gap read reaching the end). */
  | { readonly kind: 'latestShown'; readonly lastNo: number }
  | { readonly kind: 'latestFailed' }
  | { readonly kind: 'gapRequested'; readonly from: number; readonly to: number }
  /** After the commit that changed the gaps: every gap left. */
  | { readonly kind: 'gapsShown'; readonly gaps: readonly FollowGap[] }
  | { readonly kind: 'gapFailed' }
  /** A gap marker's top came near the viewport; fromBelow: it entered the look-ahead band below the viewport. */
  | { readonly kind: 'gapApproached'; readonly to: number; readonly fromBelow: boolean }
  /** A jump to post `no` (>>N's Go to post, #res-N on open, 先頭へ); `where` it is now (cache.ts postPlace), `lastNo` the newest. */
  | { readonly kind: 'jumpPost'; readonly no: number; readonly align: JumpAlign; readonly lastNo: number; readonly where: 'loaded' | 'gap' | 'later' | 'absent' }
  /** After a commit that changed the loaded posts: every loaded no. */
  | { readonly kind: 'postsShown'; readonly nos: readonly number[] }
  | { readonly kind: 'postFailed' }
  | { readonly kind: 'issued' };

export type FollowEffect =
  | { readonly kind: 'scrollToEnd' }
  /** smooth: our scroll runs on (the badge, followed by scrollSettled); instant: a jump's move, done at once. */
  | { readonly kind: 'scrollToPost'; readonly no: number; readonly motion: 'smooth' | 'instant' }
  /** The top of the page, title and all, at once. */
  | { readonly kind: 'scrollToTop' }
  | { readonly kind: 'loadLatest' }
  | { readonly kind: 'loadPost'; readonly no: number }
  | { readonly kind: 'readForward'; readonly to: number }
  | { readonly kind: 'holdPosition'; readonly residual: number }
  | { readonly kind: 'focusPost'; readonly no: number };

type Following = Extract<FollowState, { kind: 'following' }>;
type Reading = Extract<FollowState, { kind: 'reading' }>;

const NO_FOCUS: FollowFocus = { kind: 'none' };
const NO_HOLD: FollowHold = { kind: 'none' };
const HOLD: FollowHold = { kind: 'requested' };
const IDLE: ReadingJump = { kind: 'idle' };
const AWAIT_LATEST: ReadingJump = { kind: 'awaitingLatest', load: 'requested' };
const NO_AUTO_READ: FollowAutoRead = { kind: 'none' };

/** Reading at the thread's end the page opened with (not the loaded max) until the driver's first measurement. */
export const initialFollow = (end: number): FollowState => ({ kind: 'reading', seenNo: end, jump: IDLE, hold: NO_HOLD, residual: 0, autoRead: NO_AUTO_READ, focus: NO_FOCUS });

const SCROLL_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab']);

/** Classifies a DOM input event (wheel, touchstart, keydown, pointerdown) for `userScrolled`. */
export const readerInputOf = (event: { readonly type: string; readonly key?: string }): ReaderInput => {
  if (event.type === 'wheel' || event.type === 'touchstart') return 'scroll';
  return SCROLL_KEYS.has(event.key ?? '') ? 'scroll' : 'press';
};

const following = (scroll: FollowScroll, focus: FollowFocus): FollowState => ({ kind: 'following', scroll, hold: NO_HOLD, residual: 0, focus });
const reading = (seenNo: number, jump: ReadingJump, focus: FollowFocus): FollowState => ({ kind: 'reading', seenNo, jump, hold: NO_HOLD, residual: 0, autoRead: NO_AUTO_READ, focus });
const followNewest = (lastNo: number): FollowState => following('requested', { kind: 'requested', no: lastNo });

/** Steps that change nothing return the same object, so scroll events do not re-render the view. */
const withHold = <S extends FollowState>(state: S): S => (state.hold.kind === 'requested' ? state : { ...state, hold: HOLD });
const withResidual = <S extends FollowState>(state: S, residual: number): S => (state.residual === residual ? state : { ...state, residual });
const scrollTo = (state: Following, scroll: FollowScroll): Following => (state.scroll === scroll && state.residual === 0 ? state : { ...state, scroll, residual: 0 });

/** Latest: follow at once with the newest post loaded, else read the tail first. */
const onJumpLatest = (state: FollowState, seenNo: number, event: Extract<FollowEvent, { kind: 'jumpLatest' }>): FollowState =>
  event.loaded ? followNewest(event.lastNo) : reading(seenNo, AWAIT_LATEST, state.focus);

/** Our scroll is running (following: to the end; reading: to a post): a hold would cancel it. */
const isScrolling = (state: FollowState): boolean => {
  switch (state.kind) {
    case 'following':
      return state.scroll !== 'idle';
    case 'reading':
      return state.jump.kind === 'requested' || state.jump.kind === 'started';
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

type MoveEvent = Extract<FollowEvent, { kind: 'seesEnd' | 'leftEnd' | 'userScrolled' | 'postsArrived' | 'layoutChanged' | 'held' | 'scrollSettled' }>;
type JumpEvent = Extract<FollowEvent, { kind: 'jumpUnread' | 'jumpLatest' | 'latestShown' | 'latestFailed' }>;

const landed = (state: Following): FollowState => (state.scroll === 'started' ? { ...state, scroll: 'idle' } : state);

/** A scroll event short of the end while our scroll runs is that scroll, unless the page moved up (the reader). */
const followingLeft = (state: Following, event: Extract<FollowEvent, { kind: 'leftEnd' }>): FollowState => (state.scroll === 'idle' || event.up ? reading(event.lastNo, IDLE, state.focus) : state);

const followingInput = (state: Following, input: ReaderInput): FollowState => (input === 'press' ? state : scrollTo(state, 'idle'));

const onFollowingMove = (state: Following, event: MoveEvent): FollowState => {
  switch (event.kind) {
    case 'seesEnd':
    case 'scrollSettled':
      return landed(state);
    case 'leftEnd':
      return followingLeft(state, event);
    case 'userScrolled':
      return followingInput(state, event.input);
    case 'postsArrived':
      return { ...state, scroll: 'requested' };
    case 'layoutChanged':
      // Height inserted above while our scroll to the end runs (a gap read passing by): aim at the new end again.
      return isScrolling(state) ? { ...state, scroll: 'requested' } : withHold(state);
    case 'held':
      return withResidual(state, event.residual);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const withJump = (state: Reading, jump: ReadingJump): FollowState => ({ ...state, jump });

/**
 * The reader scrolled: our jump (or the tail read Latest waits for) is cancelled; the sub-pixel belongs to no place.
 * A press ends only the wait for an arrival, which nothing on the page tells of.
 */
const readingInput = (state: Reading, input: ReaderInput): FollowState => {
  if (input === 'press') return state.jump.kind === 'awaitingArrival' ? withJump(state, IDLE) : state;
  if (state.jump.kind === 'idle' && state.residual === 0) return state;
  return { ...state, jump: IDLE, residual: 0 };
};

/** Up while our scroll down runs is the reader dragging; a pending tail read is not a scroll (a hold may move up). */
const readingLeft = (state: Reading, up: boolean): FollowState => (up && isScrolling(state) ? withJump(state, IDLE) : state);

const readingSettled = (state: Reading): FollowState => (state.jump.kind === 'started' ? withJump(state, IDLE) : state);

/** Waiting for the post of a jump, read or brought by the stream. */
const isAwaitingPost = (jump: ReadingJump): jump is Extract<ReadingJump, { kind: 'awaitingPost' | 'awaitingArrival' }> => jump.kind === 'awaitingPost' || jump.kind === 'awaitingArrival';

/** A jump from the end waits there for its post: the end in view is not the reader coming back. */
const readingSeesEnd = (state: Reading): FollowState => (isAwaitingPost(state.jump) ? state : following('idle', state.focus));

const onReadingMove = (state: Reading, event: MoveEvent): FollowState => {
  switch (event.kind) {
    case 'seesEnd':
      return readingSeesEnd(state);
    case 'leftEnd':
      return readingLeft(state, event.up);
    case 'userScrolled':
      return readingInput(state, event.input);
    case 'postsArrived':
    case 'layoutChanged':
      return isScrolling(state) ? state : withHold(state);
    case 'held':
      return withResidual(state, event.residual);
    case 'scrollSettled':
      return readingSettled(state);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onMove = (state: FollowState, event: MoveEvent): FollowState => {
  switch (state.kind) {
    case 'following':
      return onFollowingMove(state, event);
    case 'reading':
      return onReadingMove(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** A type guard only in the true branch: the false branch may still be reading. */
const isAwaitingLatest = (state: FollowState): state is Reading => state.kind === 'reading' && state.jump.kind === 'awaitingLatest';

/** The badge goes away once pressed: the first unread post takes focus. Following has nothing to count. */
const onJumpUnread = (state: FollowState, event: Extract<FollowEvent, { kind: 'jumpUnread' }>): FollowState =>
  state.kind === 'following' ? state : reading(event.lastNo, { kind: 'requested', no: event.no }, { kind: 'requested', no: event.no });

const onJump = (state: FollowState, event: JumpEvent): FollowState => {
  switch (event.kind) {
    case 'jumpUnread':
      return onJumpUnread(state, event);
    case 'jumpLatest':
      return isAwaitingLatest(state) ? state : onJumpLatest(state, seenNoOf(state) ?? event.lastNo, event);
    case 'latestShown':
      return isAwaitingLatest(state) ? followNewest(event.lastNo) : state;
    case 'latestFailed':
      return isAwaitingLatest(state) ? withJump(state, IDLE) : state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const issuedJump = (jump: ReadingJump): ReadingJump => {
  switch (jump.kind) {
    case 'requested':
      return { kind: 'started' };
    case 'moveRequested':
      return IDLE;
    case 'awaitingLatest':
    case 'awaitingPost':
      return jump.load === 'requested' ? { ...jump, load: 'issued' } : jump;
    case 'awaitingArrival':
    case 'idle':
    case 'started':
      return jump;
    default: {
      const _exhaustive: never = jump;
      return _exhaustive;
    }
  }
};

const issuedScroll = (scroll: FollowScroll): FollowScroll => (scroll === 'requested' ? 'started' : scroll);

/** The effects ran: a requested scroll or read has started, the hold is done. */
const onIssued = (state: FollowState): FollowState => {
  switch (state.kind) {
    case 'following': {
      const scroll = issuedScroll(state.scroll);
      return scroll === state.scroll && state.hold.kind === 'none' ? state : { ...state, scroll, hold: NO_HOLD };
    }
    case 'reading': {
      const jump = issuedJump(state.jump);
      return jump === state.jump && state.hold.kind === 'none' && state.autoRead.kind === 'none' ? state : { ...state, jump, hold: NO_HOLD, autoRead: NO_AUTO_READ };
    }
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const withFocus = (state: FollowState, focus: FollowFocus): FollowState => (focus === state.focus ? state : { ...state, focus });

const overlaps = (gap: FollowGap, from: number, to: number): boolean => gap.from <= to && from <= gap.to;

/** The pressed gap's read is in the DOM: focus the post where the marker was if the gap closed (its button is gone). */
const onGapsShown = (focus: FollowFocus, gaps: readonly FollowGap[]): FollowFocus => {
  if (focus.kind !== 'awaitingGap') return focus;
  return gaps.some((gap) => overlaps(gap, focus.from, focus.to)) ? NO_FOCUS : { kind: 'requested', no: focus.from };
};

/** `issued` takes a requested focus (one focus per press). */
const focusOnIssued = (focus: FollowFocus): FollowFocus => (focus.kind === 'requested' ? NO_FOCUS : focus);

const isWaiting = (jump: ReadingJump): boolean => jump.kind === 'awaitingLatest' || isAwaitingPost(jump);

/** A gap press may replace the read a wait is for (paging keeps the newest press): the wait ends here. */
const endWait = (state: FollowState): FollowState => (state.kind === 'reading' && isWaiting(state.jump) ? withJump(state, IDLE) : state);

type GapEvent = Extract<FollowEvent, { kind: 'gapRequested' | 'gapsShown' | 'gapFailed' | 'gapApproached' }>;

/** Events about the gap buttons: the focus, and a gap press ends a wait. */
const onGapEvent = (state: FollowState, event: Exclude<GapEvent, { kind: 'gapApproached' }>): FollowState => {
  switch (event.kind) {
    case 'gapRequested':
      return withFocus(endWait(state), { kind: 'awaitingGap', from: event.from, to: event.to });
    case 'gapsShown':
      return withFocus(state, onGapsShown(state.focus, event.gaps));
    case 'gapFailed':
      return withFocus(state, state.focus.kind === 'awaitingGap' ? NO_FOCUS : state.focus);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Only the reader scrolling down onto a marker reads on by itself: not our scroll, not a marker already on screen. */
const onGapApproached = (state: FollowState, event: Extract<FollowEvent, { kind: 'gapApproached' }>): FollowState => {
  if (state.kind === 'following' || !event.fromBelow || state.jump.kind !== 'idle') return state;
  return { ...state, autoRead: { kind: 'requested', to: event.to } };
};

type PostJump = Extract<FollowEvent, { kind: 'jumpPost' }>;

/** A jump reads from where the reader is; from the end, the count starts at the newest post. */
const readingFrom = (state: FollowState, seenNo: number): Reading =>
  state.kind === 'reading' ? state : { kind: 'reading', seenNo, jump: IDLE, hold: NO_HOLD, residual: 0, autoRead: NO_AUTO_READ, focus: state.focus };

/** To a loaded post: scroll and focus at once; to a post in a gap: wait for its read; past the end: wait for the stream; else nothing. */
const onJumpPost = (state: FollowState, event: PostJump): FollowState => {
  switch (event.where) {
    case 'loaded':
      return { ...readingFrom(state, event.lastNo), jump: { kind: 'moveRequested', no: event.no, align: event.align }, focus: { kind: 'requested', no: event.no } };
    case 'gap':
      return { ...readingFrom(state, event.lastNo), jump: { kind: 'awaitingPost', no: event.no, align: event.align, load: 'requested' } };
    case 'later':
      return { ...readingFrom(state, event.lastNo), jump: { kind: 'awaitingArrival', no: event.no, align: event.align } };
    case 'absent':
      return state;
    default: {
      const _exhaustive: never = event.where;
      return _exhaustive;
    }
  }
};

/** The post a jump waits for is shown: scroll to it and focus it. */
const onPostsShown = (state: FollowState, nos: readonly number[]): FollowState => {
  if (state.kind !== 'reading' || !isAwaitingPost(state.jump) || !nos.includes(state.jump.no)) return state;
  const { no, align } = state.jump;
  return { ...state, jump: { kind: 'moveRequested', no, align }, focus: { kind: 'requested', no } };
};

const onPostFailed = (state: FollowState): FollowState => (state.kind === 'reading' && state.jump.kind === 'awaitingPost' ? withJump(state, IDLE) : state);

/** Events about a jump to a post. */
const onPostEvent = (state: FollowState, event: Extract<FollowEvent, { kind: 'jumpPost' | 'postsShown' | 'postFailed' }>): FollowState => {
  switch (event.kind) {
    case 'jumpPost':
      return onJumpPost(state, event);
    case 'postsShown':
      return onPostsShown(state, event.nos);
    case 'postFailed':
      return onPostFailed(state);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** The presses of the badge and Latest (and the tail read they wait on), or else the moves (scroll, resize, input). */
const onJumpOrMove = (state: FollowState, event: Exclude<FollowEvent, { kind: 'issued' | 'jumpPost' | 'postsShown' | 'postFailed' | GapEvent['kind'] }>): FollowState => {
  switch (event.kind) {
    case 'jumpUnread':
    case 'jumpLatest':
    case 'latestShown':
    case 'latestFailed':
      return onJump(state, event);
    default:
      // onMove's switches check the moves exhaustively.
      return onMove(state, event);
  }
};

export const transition = (state: FollowState, event: FollowEvent): FollowState => {
  switch (event.kind) {
    case 'jumpPost':
    case 'postsShown':
    case 'postFailed':
      return onPostEvent(state, event);
    case 'gapApproached':
      return onGapApproached(state, event);
    case 'gapRequested':
    case 'gapsShown':
    case 'gapFailed':
      return onGapEvent(state, event);
    case 'issued': {
      const issued = onIssued(state);
      return withFocus(issued, focusOnIssued(issued.focus));
    }
    default:
      return onJumpOrMove(state, event);
  }
};

/** A jump's move, done at once. */
const moveFx = (no: number, align: JumpAlign): FollowEffect => {
  switch (align) {
    case 'post':
      return { kind: 'scrollToPost', no, motion: 'instant' };
    case 'page':
      return { kind: 'scrollToTop' };
    default: {
      const _exhaustive: never = align;
      return _exhaustive;
    }
  }
};

const jumpFx = (jump: ReadingJump): readonly FollowEffect[] => {
  switch (jump.kind) {
    case 'requested':
      return [{ kind: 'scrollToPost', no: jump.no, motion: 'smooth' }];
    case 'moveRequested':
      return [moveFx(jump.no, jump.align)];
    case 'awaitingLatest':
      return jump.load === 'requested' ? [{ kind: 'loadLatest' }] : [];
    case 'awaitingPost':
      return jump.load === 'requested' ? [{ kind: 'loadPost', no: jump.no }] : [];
    case 'awaitingArrival':
    case 'idle':
    case 'started':
      return [];
    default: {
      const _exhaustive: never = jump;
      return _exhaustive;
    }
  }
};

const scrollFx = (state: FollowState): readonly FollowEffect[] => {
  switch (state.kind) {
    case 'following':
      return state.scroll === 'requested' ? [{ kind: 'scrollToEnd' }] : [];
    case 'reading':
      return jumpFx(state.jump);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const autoReadFx = (state: FollowState): readonly FollowEffect[] => (state.kind === 'reading' && state.autoRead.kind === 'requested' ? [{ kind: 'readForward', to: state.autoRead.to }] : []);

const holdFx = (state: FollowState): readonly FollowEffect[] => (state.hold.kind === 'requested' ? [{ kind: 'holdPosition', residual: state.residual }] : []);

/** Scroll first; focus after, without scrolling (the scroll is ours to run). */
export const fx = (state: FollowState): readonly FollowEffect[] => [
  ...scrollFx(state),
  ...holdFx(state),
  ...autoReadFx(state),
  ...(state.focus.kind === 'requested' ? [{ kind: 'focusPost', no: state.focus.no } as const] : []),
];

/** The badge count, derived from the cache's newest no; it is not state. */
export const unreadCount = (state: FollowState, lastNo: number): number => Math.max(0, lastNo - (seenNoOf(state) ?? lastNo));

/** The last post the reader has been counted as having seen; nothing while following. */
export const seenNoOf = (state: FollowState): number | undefined => {
  switch (state.kind) {
    case 'following':
      return undefined;
    case 'reading':
      return state.seenNo;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
