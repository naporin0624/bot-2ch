// Follow the newest post or show a "新着 N 件" badge (design spec §9). Mirrors specs/thread-follow.qnt.
// On each scroll event the driver dispatches userScrolled when the page moved up (only the reader moves it up),
// then atBottom / leftBottom measured on the end sentinel. It runs fx(state), then dispatches `issued`.
// Focus: a control the reader pressed that disappears moves focus to a post (never on arriving posts): the badge to
// the newest post, the last "前のレスを読む" page to the first post. Both variants keep the focus part.

export type FollowScroll = 'idle' | 'requested' | 'started';

/** awaitingOlder: "前のレスを読む" was pressed and its page is not shown yet; requested: focus post `no` once. */
export type FollowFocus = { readonly kind: 'none' } | { readonly kind: 'awaitingOlder' } | { readonly kind: 'requested'; readonly no: number };

export type FollowState =
  | { readonly kind: 'following'; readonly scroll: FollowScroll; readonly focus: FollowFocus }
  | { readonly kind: 'detached'; readonly seenNo: number; readonly focus: FollowFocus };

export type FollowEvent =
  | { readonly kind: 'atBottom' }
  /** `lastNo` is the last loaded post when the reader left the end. */
  | { readonly kind: 'leftBottom'; readonly lastNo: number }
  | { readonly kind: 'userScrolled' }
  | { readonly kind: 'postsArrived' }
  /** The badge was pressed; `lastNo` is the newest loaded post. */
  | { readonly kind: 'jump'; readonly lastNo: number }
  | { readonly kind: 'olderRequested' }
  /** Dispatched after the commit that shows a page: the first loaded post, and whether older pages are left. */
  | { readonly kind: 'olderShown'; readonly firstNo: number; readonly hasMore: boolean }
  | { readonly kind: 'olderFailed' }
  | { readonly kind: 'issued' };

export type FollowEffect = { readonly kind: 'scrollToBottom' } | { readonly kind: 'focusPost'; readonly no: number };

const NO_FOCUS: FollowFocus = { kind: 'none' };

/** Detached at the SSR loader's last no until the driver's first measurement. */
export const initialFollow = (lastNo: number): FollowState => ({ kind: 'detached', seenNo: lastNo, focus: NO_FOCUS });

type Following = Extract<FollowState, { kind: 'following' }>;

const following = (scroll: FollowScroll, focus: FollowFocus): FollowState => ({ kind: 'following', scroll, focus });

/** A scroll event short of the end while our own scroll runs is that scroll moving, not the reader leaving. */
const onLeftBottom = (state: Following, lastNo: number): FollowState => (state.scroll === 'idle' ? { kind: 'detached', seenNo: lastNo, focus: state.focus } : state);

/** Steps that change nothing return the same object, so scroll events do not re-render the view. */
const scrollTo = (state: Following, scroll: FollowScroll): FollowState => (state.scroll === scroll ? state : following(scroll, state.focus));

type ScrollEvent = Exclude<FollowEvent, { kind: 'jump' | 'olderRequested' | 'olderShown' | 'olderFailed' }>;

const onFollowing = (state: Following, event: ScrollEvent): FollowState => {
  switch (event.kind) {
    case 'atBottom':
      return state.scroll === 'started' ? following('idle', state.focus) : state;
    case 'leftBottom':
      return onLeftBottom(state, event.lastNo);
    case 'userScrolled':
      return scrollTo(state, 'idle');
    case 'postsArrived':
      return scrollTo(state, 'requested');
    case 'issued':
      return state.scroll === 'requested' ? following('started', state.focus) : state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onDetached = (state: Extract<FollowState, { kind: 'detached' }>, event: ScrollEvent): FollowState => {
  switch (event.kind) {
    case 'atBottom':
      return following('idle', state.focus);
    case 'leftBottom':
    case 'userScrolled':
    case 'postsArrived':
    case 'issued':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onScroll = (state: FollowState, event: ScrollEvent): FollowState => {
  switch (state.kind) {
    case 'following':
      return onFollowing(state, event);
    case 'detached':
      return onDetached(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const withFocus = (state: FollowState, focus: FollowFocus): FollowState => (focus === state.focus ? state : { ...state, focus });

/** The older page is in the DOM: focus its first post if the button went with it (no older page left). */
const onOlderShown = (focus: FollowFocus, event: Extract<FollowEvent, { kind: 'olderShown' }>): FollowFocus => {
  if (focus.kind !== 'awaitingOlder') return focus;
  return event.hasMore ? NO_FOCUS : { kind: 'requested', no: event.firstNo };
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
      return { ...following('requested', state.focus), focus: { kind: 'requested', no: event.lastNo } };
    case 'olderRequested':
    case 'olderShown':
    case 'olderFailed':
      return onOlderEvent(state, event);
    case 'issued': {
      const scrolled = onScroll(state, event);
      return withFocus(scrolled, focusOnIssued(scrolled.focus));
    }
    case 'atBottom':
    case 'leftBottom':
    case 'userScrolled':
    case 'postsArrived':
      return onScroll(state, event);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const scrollFx = (state: FollowState): readonly FollowEffect[] => {
  switch (state.kind) {
    case 'following':
      return state.scroll === 'requested' ? [{ kind: 'scrollToBottom' }] : [];
    case 'detached':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** Scroll first; focus after, without scrolling (the scroll is ours to run). */
export const fx = (state: FollowState): readonly FollowEffect[] => [...scrollFx(state), ...(state.focus.kind === 'requested' ? [{ kind: 'focusPost', no: state.focus.no } as const] : [])];

/** The badge count, derived from the cache's last no; it is not state. */
export const unreadCount = (state: FollowState, lastNo: number): number => {
  switch (state.kind) {
    case 'following':
      return 0;
    case 'detached':
      return Math.max(0, lastNo - state.seenNo);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
