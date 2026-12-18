// The newest post at the top: new posts show there, or, while the reader is further down, the view holds their
// place through any layout change above and a sticky "▲ 新着 N 件" badge counts them (design spec §9). Mirrors
// specs/thread-follow.qnt. The driver dispatches userScrolled on reader input, then seesTop / leftTop measured on
// the start sentinel on each scroll event and list resize. It runs fx(state), then dispatches `issued`.

export type FollowScroll = 'idle' | 'requested' | 'started';

/** awaitingOlder: "古いレスを読む" was pressed and its page is not shown yet; requested: focus post `no` once. */
export type FollowFocus = { readonly kind: 'none' } | { readonly kind: 'awaitingOlder' } | { readonly kind: 'requested'; readonly no: number };

/** requested: the height above the reader changed (posts arrived, a post above resized); keep their place once. */
export type FollowHold = { readonly kind: 'none' } | { readonly kind: 'requested' };

/** What a reader input does: scrolls (wheel, touch, scrolling keys), moves focus (Tab), or neither (a press). */
export type ReaderInput = 'scroll' | 'focus' | 'press';

export type FollowState =
  | { readonly kind: 'atTop'; readonly scroll: FollowScroll; readonly focus: FollowFocus }
  /**
   * residual: the sub-pixel the last hold could not scroll (the window scrolls by whole pixels); the next hold adds it.
   * movedBy focus: Tab moved the page last, so reaching the top keeps the badge for the keyboard to reach.
   */
  | {
      readonly kind: 'reading';
      readonly seenNo: number;
      readonly hold: FollowHold;
      readonly residual: number;
      readonly movedBy: 'reader' | 'focus';
      readonly focus: FollowFocus;
    };

export type FollowEvent =
  /** `lastNo`: the newest loaded post, to tell whether a Tab reader at the top still has unread posts. */
  | { readonly kind: 'seesTop'; readonly lastNo: number }
  /** `lastNo` is the newest loaded post when the reader left the top; `down`: the page moved down since the last one. */
  | { readonly kind: 'leftTop'; readonly lastNo: number; readonly down: boolean }
  | { readonly kind: 'userScrolled'; readonly input: ReaderInput }
  /** Dispatched before paint after a commit that adds posts and on a list resize: the height above may have changed. */
  | { readonly kind: 'layoutChanged' }
  /** The badge was pressed; `lastNo` is the newest loaded post. */
  | { readonly kind: 'jump'; readonly lastNo: number }
  | { readonly kind: 'olderRequested' }
  /** Dispatched after the commit that shows a page: its newest post, and whether older pages are left. */
  | { readonly kind: 'olderShown'; readonly no: number; readonly hasMore: boolean }
  | { readonly kind: 'olderFailed' }
  /** The hold ran: what it asked for minus what the window scrolled. */
  | { readonly kind: 'held'; readonly residual: number }
  | { readonly kind: 'issued' };

export type FollowEffect = { readonly kind: 'scrollToTop' } | { readonly kind: 'holdPosition'; readonly residual: number } | { readonly kind: 'focusPost'; readonly no: number };

const NO_FOCUS: FollowFocus = { kind: 'none' };
const NO_HOLD: FollowHold = { kind: 'none' };

/** Reading at the SSR loader's newest no until the driver's first measurement. */
export const initialFollow = (lastNo: number): FollowState => ({ kind: 'reading', seenNo: lastNo, hold: NO_HOLD, residual: 0, movedBy: 'reader', focus: NO_FOCUS });

const SCROLL_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Classifies a DOM input event (wheel, touchstart, keydown, pointerdown) for `userScrolled`. */
export const readerInputOf = (event: { readonly type: string; readonly key?: string }): ReaderInput => {
  if (event.type === 'wheel' || event.type === 'touchstart') return 'scroll';
  if (event.key === 'Tab') return 'focus';
  return SCROLL_KEYS.has(event.key ?? '') ? 'scroll' : 'press';
};

type AtTop = Extract<FollowState, { kind: 'atTop' }>;
type Reading = Extract<FollowState, { kind: 'reading' }>;

const atTop = (scroll: FollowScroll, focus: FollowFocus): FollowState => ({ kind: 'atTop', scroll, focus });

/** A scroll event short of the top moving up while our jump runs is that scroll, not the reader leaving. */
const onLeftTop = (state: AtTop, event: Extract<FollowEvent, { kind: 'leftTop' }>): FollowState =>
  state.scroll === 'idle' || event.down ? { kind: 'reading', seenNo: event.lastNo, hold: NO_HOLD, residual: 0, movedBy: 'reader', focus: state.focus } : state;

/** Steps that change nothing return the same object, so scroll events do not re-render the view. */
const scrollTo = (state: AtTop, scroll: FollowScroll): FollowState => (state.scroll === scroll ? state : atTop(scroll, state.focus));

type ScrollEvent = Exclude<FollowEvent, { kind: 'jump' | 'olderRequested' | 'olderShown' | 'olderFailed' }>;

const onAtTop = (state: AtTop, event: ScrollEvent): FollowState => {
  switch (event.kind) {
    case 'seesTop':
      return state.scroll === 'started' ? atTop('idle', state.focus) : state;
    case 'leftTop':
      return onLeftTop(state, event);
    case 'userScrolled':
      // A press (a click, an unrelated key) does not scroll: our jump goes on.
      return event.input === 'press' ? state : scrollTo(state, 'idle');
    case 'layoutChanged':
    case 'held':
      return state;
    case 'issued':
      return state.scroll === 'requested' ? atTop('started', state.focus) : state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const withResidual = (state: Reading, residual: number): FollowState => (state.residual === residual ? state : { ...state, residual });

/** The reader moved the page: the left-over sub-pixel no longer belongs to any place. */
const movedByReader = (state: Reading, input: ReaderInput): FollowState => {
  const movedBy = input === 'focus' ? 'focus' : 'reader';
  return state.movedBy === movedBy && state.residual === 0 ? state : { ...state, movedBy, residual: 0 };
};

/** Tab keeps the badge only while it counts something; with nothing unread the reader is simply at the top. */
const readingSeesTop = (state: Reading, lastNo: number): FollowState => (state.movedBy === 'focus' && lastNo > state.seenNo ? state : atTop('idle', state.focus));

const onReading = (state: Reading, event: ScrollEvent): FollowState => {
  switch (event.kind) {
    case 'seesTop':
      return readingSeesTop(state, event.lastNo);
    case 'layoutChanged':
      return state.hold.kind === 'requested' ? state : { ...state, hold: { kind: 'requested' } };
    case 'issued':
      return state.hold.kind === 'none' ? state : { ...state, hold: NO_HOLD };
    case 'held':
      return withResidual(state, event.residual);
    case 'userScrolled':
      return movedByReader(state, event.input);
    case 'leftTop':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onScroll = (state: FollowState, event: ScrollEvent): FollowState => {
  switch (state.kind) {
    case 'atTop':
      return onAtTop(state, event);
    case 'reading':
      return onReading(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const withFocus = (state: FollowState, focus: FollowFocus): FollowState => (focus === state.focus ? state : { ...state, focus });

/** The older page is in the DOM: focus its newest post if the button went with it (no older page left). */
const onOlderShown = (focus: FollowFocus, event: Extract<FollowEvent, { kind: 'olderShown' }>): FollowFocus => {
  if (focus.kind !== 'awaitingOlder') return focus;
  return event.hasMore ? NO_FOCUS : { kind: 'requested', no: event.no };
};

/** `issued` takes a requested focus (one focus per press). */
const focusOnIssued = (focus: FollowFocus): FollowFocus => (focus.kind === 'requested' ? NO_FOCUS : focus);

/** Events about the "older posts" button. */
const onOlderEvent = (state: FollowState, event: Extract<FollowEvent, { kind: 'olderRequested' | 'olderShown' | 'olderFailed' }>): FollowState => {
  switch (event.kind) {
    case 'olderRequested':
      return state.focus.kind === 'awaitingOlder' ? state : { ...state, focus: { kind: 'awaitingOlder' } };
    case 'olderShown':
      return withFocus(state, onOlderShown(state.focus, event));
    case 'olderFailed':
      return withFocus(state, state.focus.kind === 'awaitingOlder' ? NO_FOCUS : state.focus);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: FollowState, event: FollowEvent): FollowState => {
  switch (event.kind) {
    case 'jump':
      // The badge disappears once pressed: the newest post takes focus.
      return atTop('requested', { kind: 'requested', no: event.lastNo });
    case 'olderRequested':
    case 'olderShown':
    case 'olderFailed':
      return onOlderEvent(state, event);
    case 'issued': {
      const scrolled = onScroll(state, event);
      return withFocus(scrolled, focusOnIssued(scrolled.focus));
    }
    default:
      // The scroll events: onScroll's switches check them exhaustively.
      return onScroll(state, event);
  }
};

const scrollFx = (state: FollowState): readonly FollowEffect[] => {
  switch (state.kind) {
    case 'atTop':
      return state.scroll === 'requested' ? [{ kind: 'scrollToTop' }] : [];
    case 'reading':
      return state.hold.kind === 'requested' ? [{ kind: 'holdPosition', residual: state.residual }] : [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** Scroll first; focus after, without scrolling (the scroll is ours to run). */
export const fx = (state: FollowState): readonly FollowEffect[] => [...scrollFx(state), ...(state.focus.kind === 'requested' ? [{ kind: 'focusPost', no: state.focus.no } as const] : [])];

/** The badge count, derived from the cache's newest no; it is not state. */
export const unreadCount = (state: FollowState, lastNo: number): number => {
  switch (state.kind) {
    case 'atTop':
      return 0;
    case 'reading':
      return Math.max(0, lastNo - state.seenNo);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
