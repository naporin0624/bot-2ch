// Follow the newest post or show a "新着 N 件" badge (design spec §9). Mirrors specs/thread-follow.qnt.
// The driver measures the distance to the end on scroll events and dispatches atBottom / leftBottom; user input
// (wheel / touch / keys) is dispatched as userScrolled first. It runs fx(state), then dispatches `issued`.

export type FollowScroll = 'idle' | 'requested' | 'started';

export type FollowState = { readonly kind: 'following'; readonly scroll: FollowScroll } | { readonly kind: 'detached'; readonly seenNo: number };

export type FollowEvent =
  | { readonly kind: 'atBottom' }
  /** `lastNo` is the last loaded post when the reader left the end. */
  | { readonly kind: 'leftBottom'; readonly lastNo: number }
  | { readonly kind: 'userScrolled' }
  | { readonly kind: 'postsArrived' }
  | { readonly kind: 'jump' }
  | { readonly kind: 'issued' };

export type FollowEffect = { readonly kind: 'scrollToBottom' };

/** Detached at the SSR loader's last no until the driver's first measurement. */
export const initialFollow = (lastNo: number): FollowState => ({ kind: 'detached', seenNo: lastNo });

type Following = Extract<FollowState, { kind: 'following' }>;

const following = (scroll: FollowScroll): FollowState => ({ kind: 'following', scroll });

/** A scroll event short of the end while our own scroll runs is that scroll moving, not the reader leaving. */
const onLeftBottom = (state: Following, lastNo: number): FollowState => (state.scroll === 'idle' ? { kind: 'detached', seenNo: lastNo } : state);

/** Steps that change nothing return the same object, so scroll events do not re-render the view. */
const scrollTo = (state: Following, scroll: FollowScroll): FollowState => (state.scroll === scroll ? state : following(scroll));

// oxlint-disable-next-line complexity -- one case label per event kind
const onFollowing = (state: Following, event: FollowEvent): FollowState => {
  switch (event.kind) {
    case 'atBottom':
      return state.scroll === 'started' ? following('idle') : state;
    case 'leftBottom':
      return onLeftBottom(state, event.lastNo);
    case 'userScrolled':
      return scrollTo(state, 'idle');
    case 'postsArrived':
    case 'jump':
      return scrollTo(state, 'requested');
    case 'issued':
      return state.scroll === 'requested' ? following('started') : state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onDetached = (state: Extract<FollowState, { kind: 'detached' }>, event: FollowEvent): FollowState => {
  switch (event.kind) {
    case 'atBottom':
      return following('idle');
    case 'jump':
      return following('requested');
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

export const transition = (state: FollowState, event: FollowEvent): FollowState => {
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

export const fx = (state: FollowState): readonly FollowEffect[] => {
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
