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

const following = (scroll: FollowScroll): FollowState => ({ kind: 'following', scroll });

/** A scroll event short of the end while our own scroll runs is that scroll moving, not the reader leaving. */
const onLeftBottom = (scroll: FollowScroll, lastNo: number): FollowState => (scroll === 'idle' ? { kind: 'detached', seenNo: lastNo } : following(scroll));

// oxlint-disable-next-line complexity -- one case label per event kind
const onFollowing = (scroll: FollowScroll, event: FollowEvent): FollowState => {
  switch (event.kind) {
    case 'atBottom':
      return following(scroll === 'started' ? 'idle' : scroll);
    case 'leftBottom':
      return onLeftBottom(scroll, event.lastNo);
    case 'userScrolled':
      return following('idle');
    case 'postsArrived':
    case 'jump':
      return following('requested');
    case 'issued':
      return following(scroll === 'requested' ? 'started' : scroll);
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
      return onFollowing(state.scroll, event);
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
