// The newest post at the top: new posts show there, or, while the reader is further down, the view holds their
// place and a sticky "▲ 新着 N 件" badge counts them (design spec §9). Mirrors specs/thread-follow.qnt.
// The driver dispatches userScrolled on reader input (wheel, touch, keys, pointer), then seesTop / leftTop measured
// on the start sentinel on each scroll event and list resize. It runs fx(state), then dispatches `issued`.

export type FollowScroll = 'idle' | 'requested' | 'started';

/** awaitingOlder: "古いレスを読む" was pressed and its page is not shown yet; requested: focus post `no` once. */
export type FollowFocus = { readonly kind: 'none' } | { readonly kind: 'awaitingOlder' } | { readonly kind: 'requested'; readonly no: number };

/** requested: posts were inserted above `topNo` (the newest post before them); scroll down by their height once. */
export type FollowHold = { readonly kind: 'none' } | { readonly kind: 'requested'; readonly topNo: number };

export type FollowState =
  | { readonly kind: 'atTop'; readonly scroll: FollowScroll; readonly focus: FollowFocus }
  /** residual: the sub-pixel the last hold could not scroll (the window scrolls by whole pixels); the next hold adds it. */
  | { readonly kind: 'reading'; readonly seenNo: number; readonly hold: FollowHold; readonly residual: number; readonly focus: FollowFocus };

export type FollowEvent =
  | { readonly kind: 'seesTop' }
  /** `lastNo` is the newest loaded post when the reader left the top. */
  | { readonly kind: 'leftTop'; readonly lastNo: number }
  | { readonly kind: 'userScrolled' }
  /** Dispatched after the commit that shows new posts; `topNo` was the newest post before them. */
  | { readonly kind: 'postsArrived'; readonly topNo: number }
  /** The badge was pressed; `lastNo` is the newest loaded post. */
  | { readonly kind: 'jump'; readonly lastNo: number }
  | { readonly kind: 'olderRequested' }
  /** Dispatched after the commit that shows a page: its newest post, and whether older pages are left. */
  | { readonly kind: 'olderShown'; readonly no: number; readonly hasMore: boolean }
  | { readonly kind: 'olderFailed' }
  /** The hold ran: what it asked for minus what the window scrolled. */
  | { readonly kind: 'held'; readonly residual: number }
  | { readonly kind: 'issued' };

export type FollowEffect =
  | { readonly kind: 'scrollToTop' }
  | { readonly kind: 'holdPosition'; readonly topNo: number; readonly residual: number }
  | { readonly kind: 'focusPost'; readonly no: number };

const NO_FOCUS: FollowFocus = { kind: 'none' };
const NO_HOLD: FollowHold = { kind: 'none' };

/** Reading at the SSR loader's newest no until the driver's first measurement. */
export const initialFollow = (lastNo: number): FollowState => ({ kind: 'reading', seenNo: lastNo, hold: NO_HOLD, residual: 0, focus: NO_FOCUS });

type AtTop = Extract<FollowState, { kind: 'atTop' }>;
type Reading = Extract<FollowState, { kind: 'reading' }>;

const atTop = (scroll: FollowScroll, focus: FollowFocus): FollowState => ({ kind: 'atTop', scroll, focus });

/** A scroll event short of the top while our jump runs is that scroll moving, not the reader leaving. */
const onLeftTop = (state: AtTop, lastNo: number): FollowState => (state.scroll === 'idle' ? { kind: 'reading', seenNo: lastNo, hold: NO_HOLD, residual: 0, focus: state.focus } : state);

/** Steps that change nothing return the same object, so scroll events do not re-render the view. */
const scrollTo = (state: AtTop, scroll: FollowScroll): FollowState => (state.scroll === scroll ? state : atTop(scroll, state.focus));

type ScrollEvent = Exclude<FollowEvent, { kind: 'jump' | 'olderRequested' | 'olderShown' | 'olderFailed' }>;

const onAtTop = (state: AtTop, event: ScrollEvent): FollowState => {
  switch (event.kind) {
    case 'seesTop':
      return state.scroll === 'started' ? atTop('idle', state.focus) : state;
    case 'leftTop':
      return onLeftTop(state, event.lastNo);
    case 'userScrolled':
      return scrollTo(state, 'idle');
    case 'postsArrived':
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

const onReading = (state: Reading, event: ScrollEvent): FollowState => {
  switch (event.kind) {
    case 'seesTop':
      return atTop('idle', state.focus);
    case 'postsArrived':
      return { ...state, hold: { kind: 'requested', topNo: event.topNo } };
    case 'issued':
      return state.hold.kind === 'none' ? state : { ...state, hold: NO_HOLD };
    case 'held':
      return withResidual(state, event.residual);
    case 'userScrolled':
      // The reader moved the page: the left-over sub-pixel no longer belongs to any place.
      return withResidual(state, 0);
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
      return state.hold.kind === 'requested' ? [{ kind: 'holdPosition', topNo: state.hold.topNo, residual: state.residual }] : [];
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
