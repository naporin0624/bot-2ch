import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import type { PostBody } from '@bot-2ch/domain/model';

// "Read more" for a post body over the render cap (design spec §7). Mirrors specs/read-more.qnt.
// A `full` body over the cap is revealed locally; a `truncated` one is pulled with read_post chunks from offset 0
// and rendered as one concatenated string. The driver runs fx(state), then dispatches `issued`. When the body is
// complete the button disappears, so focus moves to the body once (focusBody); a partial body keeps its button.

export type ReadMoreRequest = 'requested' | 'started';

/** none: complete from the start (nothing was pressed); requested → done once the body took focus. */
export type ReadMoreFocus = 'none' | 'requested' | 'done';

export type ReadMoreRest = { readonly kind: 'local'; readonly markdown: string } | { readonly kind: 'remote' };

export type ReadMoreState =
  | { readonly kind: 'complete'; readonly text: string; readonly focus: ReadMoreFocus }
  | { readonly kind: 'collapsed'; readonly rest: ReadMoreRest }
  | { readonly kind: 'loading'; readonly text: string; readonly offset: number; readonly request: ReadMoreRequest }
  | { readonly kind: 'partial'; readonly text: string; readonly nextOffset: number }
  | { readonly kind: 'failed'; readonly text: string; readonly offset: number };

export type ReadMoreEvent =
  | { readonly kind: 'expand' }
  | { readonly kind: 'chunkLoaded'; readonly offset: number; readonly text: string; readonly nextOffset: number | null }
  | { readonly kind: 'chunkFailed'; readonly offset: number }
  | { readonly kind: 'issued' };

export type ReadMoreEffect = { readonly kind: 'fetchChunk'; readonly offset: number; readonly length: number } | { readonly kind: 'focusBody' };

export const initialReadMore = (body: PostBody): ReadMoreState => {
  switch (body.kind) {
    case 'full':
      return body.markdown.length > MAX_RENDER_CHARS ? { kind: 'collapsed', rest: { kind: 'local', markdown: body.markdown } } : { kind: 'complete', text: body.markdown, focus: 'none' };
    case 'truncated':
      return { kind: 'collapsed', rest: { kind: 'remote' } };
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

/** What is shown before the reader expands the body. */
export const previewOf = (body: PostBody): string => {
  switch (body.kind) {
    case 'full':
      return body.markdown.slice(0, MAX_RENDER_CHARS);
    case 'truncated':
      return body.excerpt;
    default: {
      const _exhaustive: never = body;
      return _exhaustive;
    }
  }
};

const request = (text: string, offset: number): ReadMoreState => ({ kind: 'loading', text, offset, request: 'requested' });

const onCollapsed = (rest: ReadMoreRest): ReadMoreState => {
  switch (rest.kind) {
    case 'local':
      return { kind: 'complete', text: rest.markdown, focus: 'requested' };
    case 'remote':
      return request('', 0);
    default: {
      const _exhaustive: never = rest;
      return _exhaustive;
    }
  }
};

const appendChunk = (state: Extract<ReadMoreState, { kind: 'loading' }>, event: Extract<ReadMoreEvent, { kind: 'chunkLoaded' }>): ReadMoreState => {
  // A late duplicate of an earlier chunk must not be appended twice.
  if (event.offset !== state.offset) return state;
  const text = state.text + event.text;
  return event.nextOffset === null ? { kind: 'complete', text, focus: 'requested' } : { kind: 'partial', text, nextOffset: event.nextOffset };
};

const onLoading = (state: Extract<ReadMoreState, { kind: 'loading' }>, event: ReadMoreEvent): ReadMoreState => {
  switch (event.kind) {
    case 'expand':
      return state;
    case 'chunkLoaded':
      return appendChunk(state, event);
    case 'chunkFailed':
      return event.offset === state.offset ? { kind: 'failed', text: state.text, offset: state.offset } : state;
    case 'issued':
      return { ...state, request: 'started' };
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

/** `issued` takes a requested focus; nothing else changes a complete body. */
const onComplete = (state: Extract<ReadMoreState, { kind: 'complete' }>, event: ReadMoreEvent): ReadMoreState =>
  event.kind === 'issued' && state.focus === 'requested' ? { ...state, focus: 'done' } : state;

export const transition = (state: ReadMoreState, event: ReadMoreEvent): ReadMoreState => {
  switch (state.kind) {
    case 'complete':
      return onComplete(state, event);
    case 'collapsed':
      return event.kind === 'expand' ? onCollapsed(state.rest) : state;
    case 'loading':
      return onLoading(state, event);
    case 'partial':
      return event.kind === 'expand' ? request(state.text, state.nextOffset) : state;
    case 'failed':
      return event.kind === 'expand' ? request(state.text, state.offset) : state;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: ReadMoreState): readonly ReadMoreEffect[] => {
  switch (state.kind) {
    case 'loading':
      return state.request === 'requested' ? [{ kind: 'fetchChunk', offset: state.offset, length: MAX_RENDER_CHARS }] : [];
    case 'complete':
      return state.focus === 'requested' ? [{ kind: 'focusBody' }] : [];
    case 'collapsed':
    case 'partial':
    case 'failed':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** The markdown to render: the preview until the first chunk arrives. */
export const visibleText = (state: ReadMoreState, preview: string): string => {
  switch (state.kind) {
    case 'complete':
      return state.text;
    case 'collapsed':
      return preview;
    case 'loading':
    case 'partial':
    case 'failed':
      return state.text === '' ? preview : state.text;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
