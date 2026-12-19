export type GalleryState = { readonly kind: 'closed' } | { readonly kind: 'open'; readonly index: number };

export type GalleryEvent = { readonly kind: 'opened'; readonly index: number } | { readonly kind: 'moved'; readonly step: 1 | -1 } | { readonly kind: 'closed' };

export const CLOSED: GalleryState = { kind: 'closed' };

const inRange = (index: number, count: number): boolean => index >= 0 && index < count;

const onClosed = (state: GalleryState, event: GalleryEvent, count: number): GalleryState => {
  switch (event.kind) {
    case 'opened':
      return inRange(event.index, count) ? { kind: 'open', index: event.index } : state;
    case 'moved':
      return state;
    case 'closed':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onOpen = (state: GalleryState & { readonly kind: 'open' }, event: GalleryEvent, count: number): GalleryState => {
  switch (event.kind) {
    case 'opened':
      return inRange(event.index, count) ? { kind: 'open', index: event.index } : state;
    case 'moved': {
      const index = state.index + event.step;
      return inRange(index, count) ? { kind: 'open', index } : state;
    }
    case 'closed':
      return CLOSED;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Pure gallery automaton over `count` images: moves stop at both ends (no wrap). */
export const transition = (state: GalleryState, event: GalleryEvent, count: number): GalleryState => {
  switch (state.kind) {
    case 'closed':
      return onClosed(state, event, count);
    case 'open':
      return onOpen(state, event, count);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
