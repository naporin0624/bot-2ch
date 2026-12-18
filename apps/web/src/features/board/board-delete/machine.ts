import type { BoardSlug } from '@bot-2ch/domain/model';
import { reasonSchema } from '@bot-2ch/domain/schemas';

// The "板を削除" dialog and its request (specs/board-delete.qnt). A 404 answer means the board is already gone
// (an earlier attempt whose answer was lost, or another admin), so it ends the flow like a success.

export type BoardDeleteInput = { readonly reason: string; readonly typed: string };

/** Why a request did not delete the board; the admin may retry. */
export type DeleteFailure = 'forbidden' | 'invalid' | 'unavailable';

export type BoardDeleteState =
  | { readonly kind: 'idle'; readonly board: BoardSlug }
  | { readonly kind: 'confirming'; readonly board: BoardSlug; readonly input: BoardDeleteInput }
  | { readonly kind: 'submitting'; readonly board: BoardSlug; readonly input: BoardDeleteInput; readonly request: 'requested' | 'sent' }
  | { readonly kind: 'failed'; readonly board: BoardSlug; readonly input: BoardDeleteInput; readonly failure: DeleteFailure }
  | { readonly kind: 'done'; readonly board: BoardSlug; readonly nav: 'requested' | 'issued' };

export type BoardDeleteEvent =
  | { readonly kind: 'open' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'reasonChanged'; readonly value: string }
  | { readonly kind: 'typedChanged'; readonly value: string }
  | { readonly kind: 'submit' }
  | { readonly kind: 'succeeded' }
  | { readonly kind: 'rejected'; readonly failure: DeleteFailure | 'notFound' }
  | { readonly kind: 'issued' };

export type BoardDeleteEffect =
  | { readonly kind: 'deleteBoard'; readonly board: BoardSlug; readonly reason: string }
  | { readonly kind: 'forgetBoard'; readonly board: BoardSlug }
  | { readonly kind: 'navigateHome' };

const EMPTY: BoardDeleteInput = { reason: '', typed: '' };

export const initialBoardDelete = (board: BoardSlug): BoardDeleteState => ({ kind: 'idle', board });

const fits = (board: BoardSlug, input: BoardDeleteInput): boolean => input.typed === board && reasonSchema.safeParse(input.reason).success;

/** Whether `submit` moves on: the slug typed exactly and a reason within reasonSchema. */
export const canSubmit = (state: BoardDeleteState): boolean => {
  switch (state.kind) {
    case 'confirming':
    case 'failed':
      return fits(state.board, state.input);
    case 'idle':
    case 'submitting':
    case 'done':
      return false;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

/** Confirming and failed take the same input events; failed forgets its failure on any edit. */
const onInput = (state: Extract<BoardDeleteState, { kind: 'confirming' | 'failed' }>, event: BoardDeleteEvent): BoardDeleteState => {
  switch (event.kind) {
    case 'cancel':
      return { kind: 'idle', board: state.board };
    case 'reasonChanged':
      return { kind: 'confirming', board: state.board, input: { ...state.input, reason: event.value } };
    case 'typedChanged':
      return { kind: 'confirming', board: state.board, input: { ...state.input, typed: event.value } };
    case 'submit':
      return canSubmit(state) ? { kind: 'submitting', board: state.board, input: state.input, request: 'requested' } : state;
    case 'open':
    case 'succeeded':
    case 'rejected':
    case 'issued':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onAnswer = (state: Extract<BoardDeleteState, { kind: 'submitting' }>, failure: DeleteFailure | 'notFound'): BoardDeleteState =>
  failure === 'notFound' ? { kind: 'done', board: state.board, nav: 'requested' } : { kind: 'failed', board: state.board, input: state.input, failure };

const onSubmitting = (state: Extract<BoardDeleteState, { kind: 'submitting' }>, event: BoardDeleteEvent): BoardDeleteState => {
  switch (event.kind) {
    case 'issued':
      return state.request === 'requested' ? { ...state, request: 'sent' } : state;
    case 'succeeded':
      return { kind: 'done', board: state.board, nav: 'requested' };
    case 'rejected':
      return onAnswer(state, event.failure);
    case 'open':
    case 'cancel':
    case 'reasonChanged':
    case 'typedChanged':
    case 'submit':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onIdle = (state: Extract<BoardDeleteState, { kind: 'idle' }>, event: BoardDeleteEvent): BoardDeleteState => {
  switch (event.kind) {
    case 'open':
      return { kind: 'confirming', board: state.board, input: EMPTY };
    case 'cancel':
    case 'reasonChanged':
    case 'typedChanged':
    case 'submit':
    case 'succeeded':
    case 'rejected':
    case 'issued':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

const onDone = (state: Extract<BoardDeleteState, { kind: 'done' }>, event: BoardDeleteEvent): BoardDeleteState => {
  switch (event.kind) {
    case 'issued':
      return state.nav === 'requested' ? { ...state, nav: 'issued' } : state;
    case 'open':
    case 'cancel':
    case 'reasonChanged':
    case 'typedChanged':
    case 'submit':
    case 'succeeded':
    case 'rejected':
      return state;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
};

export const transition = (state: BoardDeleteState, event: BoardDeleteEvent): BoardDeleteState => {
  switch (state.kind) {
    case 'idle':
      return onIdle(state, event);
    case 'confirming':
    case 'failed':
      return onInput(state, event);
    case 'submitting':
      return onSubmitting(state, event);
    case 'done':
      return onDone(state, event);
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};

export const fx = (state: BoardDeleteState): readonly BoardDeleteEffect[] => {
  switch (state.kind) {
    case 'submitting':
      return state.request === 'requested' ? [{ kind: 'deleteBoard', board: state.board, reason: state.input.reason.trim() }] : [];
    case 'done':
      return state.nav === 'requested' ? [{ kind: 'forgetBoard', board: state.board }, { kind: 'navigateHome' }] : [];
    case 'idle':
    case 'confirming':
    case 'failed':
      return [];
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
};
