import { MAX_RENDER_CHARS } from '@bot-2ch/domain/markdown-policy';
import { describe, expect, it } from 'vitest';
import { type ReadMoreEvent, type ReadMoreState, fx, initialReadMore, previewOf, transition, visibleText } from './read-more';

const long = 'a'.repeat(MAX_RENDER_CHARS + 1);

const complete: ReadMoreState = { kind: 'complete', text: 'whole', focus: 'none' };
const focusing: ReadMoreState = { kind: 'complete', text: 'whole', focus: 'requested' };
const focused: ReadMoreState = { kind: 'complete', text: 'whole', focus: 'done' };
const collapsedLocal: ReadMoreState = { kind: 'collapsed', rest: { kind: 'local', markdown: 'whole body' } };
const collapsedRemote: ReadMoreState = { kind: 'collapsed', rest: { kind: 'remote' } };
const requested: ReadMoreState = { kind: 'loading', text: 'ab', offset: 2, request: 'requested' };
const started: ReadMoreState = { kind: 'loading', text: 'ab', offset: 2, request: 'started' };
const partial: ReadMoreState = { kind: 'partial', text: 'abcd', nextOffset: 4 };
const failed: ReadMoreState = { kind: 'failed', text: 'ab', offset: 2 };

const expand: ReadMoreEvent = { kind: 'expand' };
const issued: ReadMoreEvent = { kind: 'issued' };
const loadedMore: ReadMoreEvent = { kind: 'chunkLoaded', offset: 2, text: 'cd', nextOffset: 4 };
const loadedLast: ReadMoreEvent = { kind: 'chunkLoaded', offset: 2, text: 'cd', nextOffset: null };
const loadedStale: ReadMoreEvent = { kind: 'chunkLoaded', offset: 0, text: 'ab', nextOffset: 2 };
const failedHere: ReadMoreEvent = { kind: 'chunkFailed', offset: 2 };
const failedStale: ReadMoreEvent = { kind: 'chunkFailed', offset: 0 };

describe('initialReadMore', () => {
  it('shows a full body within the cap at once', () => {
    expect(initialReadMore({ kind: 'full', markdown: 'hi', chars: 2 })).toEqual({ kind: 'complete', text: 'hi', focus: 'none' });
    const atCap = 'a'.repeat(MAX_RENDER_CHARS);
    expect(initialReadMore({ kind: 'full', markdown: atCap, chars: MAX_RENDER_CHARS })).toEqual({ kind: 'complete', text: atCap, focus: 'none' });
  });

  it('keeps the rest of a full body over the cap locally', () => {
    expect(initialReadMore({ kind: 'full', markdown: long, chars: long.length })).toEqual({ kind: 'collapsed', rest: { kind: 'local', markdown: long } });
  });

  it('pulls a truncated body from the server', () => {
    expect(initialReadMore({ kind: 'truncated', excerpt: 'ex', chars: 50_000 })).toEqual({ kind: 'collapsed', rest: { kind: 'remote' } });
  });
});

describe('previewOf', () => {
  it('is the whole markdown within the cap, the first MAX_RENDER_CHARS over it, or the excerpt', () => {
    expect(previewOf({ kind: 'full', markdown: 'hi', chars: 2 })).toBe('hi');
    expect(previewOf({ kind: 'full', markdown: long, chars: long.length })).toBe(long.slice(0, MAX_RENDER_CHARS));
    expect(previewOf({ kind: 'truncated', excerpt: 'ex', chars: 50_000 })).toBe('ex');
  });
});

describe('transition', () => {
  it.each<[string, ReadMoreState, ReadMoreEvent, ReadMoreState]>([
    ['complete + expand', complete, expand, complete],
    ['complete + chunkLoaded', complete, loadedMore, complete],
    ['complete + chunkFailed', complete, failedHere, complete],
    ['complete + issued', complete, issued, complete],
    ['complete (focus requested) + issued: focused once', focusing, issued, focused],
    ['complete (focused) + issued', focused, issued, focused],
    ['complete (focus requested) + expand', focusing, expand, focusing],

    ['collapsed local + expand: the button goes, focus moves to the body', collapsedLocal, expand, { kind: 'complete', text: 'whole body', focus: 'requested' }],
    ['collapsed remote + expand', collapsedRemote, expand, { kind: 'loading', text: '', offset: 0, request: 'requested' }],
    ['collapsed + chunkLoaded', collapsedRemote, loadedMore, collapsedRemote],
    ['collapsed + chunkFailed', collapsedRemote, failedHere, collapsedRemote],
    ['collapsed + issued', collapsedRemote, issued, collapsedRemote],

    ['loading + expand', requested, expand, requested],
    ['loading + chunkLoaded with more', started, loadedMore, { kind: 'partial', text: 'abcd', nextOffset: 4 }],
    ['loading + last chunkLoaded: the button goes, focus moves to the body', started, loadedLast, { kind: 'complete', text: 'abcd', focus: 'requested' }],
    ['loading + stale chunkLoaded', started, loadedStale, started],
    ['loading + chunkFailed', started, failedHere, { kind: 'failed', text: 'ab', offset: 2 }],
    ['loading + stale chunkFailed', started, failedStale, started],
    ['loading requested + issued', requested, issued, started],
    ['loading started + issued', started, issued, started],

    ['partial + expand', partial, expand, { kind: 'loading', text: 'abcd', offset: 4, request: 'requested' }],
    ['partial + chunkLoaded', partial, loadedMore, partial],
    ['partial + chunkFailed', partial, failedHere, partial],
    ['partial + issued', partial, issued, partial],

    ['failed + expand', failed, expand, { kind: 'loading', text: 'ab', offset: 2, request: 'requested' }],
    ['failed + chunkLoaded', failed, loadedMore, failed],
    ['failed + chunkFailed', failed, failedHere, failed],
    ['failed + issued', failed, issued, failed],
  ])('%s', (_name, state, event, expected) => {
    expect(transition(state, event)).toEqual(expected);
  });
});

describe('transition identity', () => {
  it.each<[ReadMoreState, ReadMoreEvent]>([
    [complete, issued],
    [focused, issued],
    [complete, expand],
  ])('%o + %o returns the same state', (state, event) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each<[ReadMoreState, ReturnType<typeof fx>]>([
    [complete, []],
    [focusing, [{ kind: 'focusBody' }]],
    [focused, []],
    [collapsedLocal, []],
    [requested, [{ kind: 'fetchChunk', offset: 2, length: MAX_RENDER_CHARS }]],
    [started, []],
    [partial, []],
    [failed, []],
  ])('%o', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});

describe('visibleText', () => {
  it.each<[ReadMoreState, string]>([
    [complete, 'whole'],
    [focusing, 'whole'],
    [collapsedRemote, 'preview'],
    [{ kind: 'loading', text: '', offset: 0, request: 'requested' }, 'preview'],
    [requested, 'ab'],
    [partial, 'abcd'],
    [failed, 'ab'],
    [{ kind: 'failed', text: '', offset: 0 }, 'preview'],
  ])('%o', (state, text) => {
    expect(visibleText(state, 'preview')).toBe(text);
  });
});
