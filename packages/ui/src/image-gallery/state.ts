export type GalleryState = { readonly kind: 'closed' } | { readonly kind: 'open'; readonly index: number };

export type GalleryEvent = { readonly kind: 'opened'; readonly imageID: string } | { readonly kind: 'moved'; readonly step: 1 | -1 } | { readonly kind: 'closed' };

export const CLOSED: GalleryState = { kind: 'closed' };

/** Whether a move by `step` stays inside a gallery of `count` images (no wrap). */
export const canMove = (state: GalleryState, step: 1 | -1, count: number): boolean => {
  switch (state.kind) {
    case 'closed':
      return false;
    case 'open': {
      const index = state.index + step;
      return index >= 0 && index < count;
    }
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

const openAt = (state: GalleryState, imageID: string, imageIDs: readonly string[]): GalleryState => {
  const index = imageIDs.indexOf(imageID);
  return index === -1 ? state : { kind: 'open', index };
};

const onClosed = (state: GalleryState, event: GalleryEvent, imageIDs: readonly string[]): GalleryState => {
  switch (event.kind) {
    case 'opened':
      return openAt(state, event.imageID, imageIDs);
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

const onOpen = (state: GalleryState & { readonly kind: 'open' }, event: GalleryEvent, imageIDs: readonly string[]): GalleryState => {
  switch (event.kind) {
    case 'opened':
      return openAt(state, event.imageID, imageIDs);
    case 'moved':
      return canMove(state, event.step, imageIDs.length) ? { kind: 'open', index: state.index + event.step } : state;
    case 'closed':
      return CLOSED;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** Pure gallery automaton over the gallery's image ids: an unknown id does not open, moves stop at both ends. */
export const transition = (state: GalleryState, event: GalleryEvent, imageIDs: readonly string[]): GalleryState => {
  switch (state.kind) {
    case 'closed':
      return onClosed(state, event, imageIDs);
    case 'open':
      return onOpen(state, event, imageIDs);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
