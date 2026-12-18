import type { BoardSlug } from '@bot-2ch/domain/model';
import { describe, expect, it } from 'vitest';
import { type BoardDeleteEvent, type BoardDeleteState, canSubmit, fx, initialBoardDelete, transition } from './machine';

const board = 'news' as BoardSlug;
const ready = { reason: 'spam', typed: 'news' };
const blank = { reason: '', typed: '' };

const idle: BoardDeleteState = { kind: 'idle', board };
const confirming: BoardDeleteState = { kind: 'confirming', board, input: ready };
const unready: BoardDeleteState = { kind: 'confirming', board, input: { reason: 'spam', typed: 'new' } };
const requested: BoardDeleteState = { kind: 'submitting', board, input: ready, request: 'requested' };
const sent: BoardDeleteState = { kind: 'submitting', board, input: ready, request: 'sent' };
const failed: BoardDeleteState = { kind: 'failed', board, input: ready, failure: 'unavailable' };
const done: BoardDeleteState = { kind: 'done', board, nav: 'requested' };
const navigated: BoardDeleteState = { kind: 'done', board, nav: 'issued' };
const waiting: BoardDeleteState = { kind: 'detached', board, answer: 'waiting' };
const deleted: BoardDeleteState = { kind: 'detached', board, answer: 'deleted' };
const settled: BoardDeleteState = { kind: 'detached', board, answer: 'settled' };

const open: BoardDeleteEvent = { kind: 'open' };
const cancel: BoardDeleteEvent = { kind: 'cancel' };
const reason: BoardDeleteEvent = { kind: 'reasonChanged', value: 'closed' };
const typed: BoardDeleteEvent = { kind: 'typedChanged', value: 'ne' };
const submit: BoardDeleteEvent = { kind: 'submit' };
const succeeded: BoardDeleteEvent = { kind: 'succeeded' };
const forbidden: BoardDeleteEvent = { kind: 'rejected', failure: 'forbidden' };
const notFound: BoardDeleteEvent = { kind: 'rejected', failure: 'notFound' };
const issued: BoardDeleteEvent = { kind: 'issued' };
const detached: BoardDeleteEvent = { kind: 'detached' };

describe('initialBoardDelete', () => {
  it('starts closed', () => {
    expect(initialBoardDelete(board)).toEqual(idle);
  });
});

describe('transition', () => {
  it.each<[string, BoardDeleteState, BoardDeleteEvent, BoardDeleteState]>([
    ['idle + open: empty fields', idle, open, { kind: 'confirming', board, input: blank }],
    ['idle + cancel', idle, cancel, idle],
    ['idle + reasonChanged', idle, reason, idle],
    ['idle + typedChanged', idle, typed, idle],
    ['idle + submit', idle, submit, idle],
    ['idle + succeeded', idle, succeeded, idle],
    ['idle + rejected', idle, forbidden, idle],
    ['idle + issued', idle, issued, idle],

    ['confirming + open', confirming, open, confirming],
    ['confirming + cancel', confirming, cancel, idle],
    ['confirming + reasonChanged', confirming, reason, { kind: 'confirming', board, input: { reason: 'closed', typed: 'news' } }],
    ['confirming + typedChanged', confirming, typed, { kind: 'confirming', board, input: { reason: 'spam', typed: 'ne' } }],
    ['confirming + submit when ready', confirming, submit, requested],
    ['confirming + submit before the slug matches', unready, submit, unready],
    ['confirming + succeeded', confirming, succeeded, confirming],
    ['confirming + rejected', confirming, forbidden, confirming],
    ['confirming + issued', confirming, issued, confirming],

    ['submitting + open', sent, open, sent],
    ['submitting + cancel: cannot be dismissed', sent, cancel, sent],
    ['submitting + reasonChanged', sent, reason, sent],
    ['submitting + typedChanged', sent, typed, sent],
    ['submitting + submit: one request at a time', sent, submit, sent],
    ['submitting + issued: the request is out', requested, issued, sent],
    ['submitting sent + issued', sent, issued, sent],
    ['submitting + succeeded', sent, succeeded, done],
    ['submitting requested + succeeded', requested, succeeded, done],
    ['submitting + rejected notFound: already gone', sent, notFound, done],
    ['submitting + rejected forbidden', sent, forbidden, { kind: 'failed', board, input: ready, failure: 'forbidden' }],
    ['submitting + rejected invalid', sent, { kind: 'rejected', failure: 'invalid' }, { kind: 'failed', board, input: ready, failure: 'invalid' }],
    ['submitting + rejected unavailable', sent, { kind: 'rejected', failure: 'unavailable' }, failed],

    ['failed + open', failed, open, failed],
    ['failed + cancel', failed, cancel, idle],
    ['failed + reasonChanged clears the failure', failed, reason, { kind: 'confirming', board, input: { reason: 'closed', typed: 'news' } }],
    ['failed + typedChanged clears the failure', failed, typed, { kind: 'confirming', board, input: { reason: 'spam', typed: 'ne' } }],
    ['failed + submit retries', failed, submit, requested],
    ['failed + submit when the input no longer fits', { ...failed, input: { reason: ' ', typed: 'news' } }, submit, { ...failed, input: { reason: ' ', typed: 'news' } }],
    ['failed + succeeded', failed, succeeded, failed],
    ['failed + rejected', failed, notFound, failed],
    ['failed + issued', failed, issued, failed],

    ['done + open', done, open, done],
    ['done + cancel', done, cancel, done],
    ['done + reasonChanged', done, reason, done],
    ['done + typedChanged', done, typed, done],
    ['done + submit', done, submit, done],
    ['done + succeeded', done, succeeded, done],
    ['done + rejected', done, forbidden, done],
    ['done + issued: navigation is out', done, issued, navigated],
    ['done issued + issued', navigated, issued, navigated],

    ['idle + detached', idle, detached, settled],
    ['confirming + detached', confirming, detached, settled],
    ['failed + detached', failed, detached, settled],
    ['submitting sent + detached: the answer is still on the wire', sent, detached, waiting],
    ['submitting requested + detached', requested, detached, waiting],
    ['done + detached: never navigate again', done, detached, settled],
    ['done issued + detached', navigated, detached, settled],
    ['detached waiting + succeeded: forget, but stay on the page', waiting, succeeded, deleted],
    ['detached waiting + rejected notFound: already gone', waiting, notFound, deleted],
    ['detached waiting + rejected forbidden', waiting, forbidden, settled],
    ['detached waiting + issued', waiting, issued, waiting],
    ['detached waiting + open', waiting, open, waiting],
    ['detached waiting + cancel', waiting, cancel, waiting],
    ['detached waiting + reasonChanged', waiting, reason, waiting],
    ['detached waiting + typedChanged', waiting, typed, waiting],
    ['detached waiting + submit', waiting, submit, waiting],
    ['detached waiting + detached', waiting, detached, waiting],
    ['detached deleted + issued: the caches are forgotten', deleted, issued, settled],
    ['detached deleted + succeeded', deleted, succeeded, deleted],
    ['detached deleted + detached', deleted, detached, deleted],
    ['detached settled + succeeded', settled, succeeded, settled],
    ['detached settled + rejected', settled, notFound, settled],
    ['detached settled + issued', settled, issued, settled],
    ['detached settled + open', settled, open, settled],
  ])('%s', (_name, state, event, expected) => {
    expect(transition(state, event)).toEqual(expected);
  });

  it('returns the same state for an ignored event', () => {
    expect(transition(sent, cancel)).toBe(sent);
    expect(transition(unready, submit)).toBe(unready);
    expect(transition(sent, issued)).toBe(sent);
    expect(transition(navigated, issued)).toBe(navigated);
    expect(transition(waiting, issued)).toBe(waiting);
    expect(transition(settled, succeeded)).toBe(settled);
  });
});

describe('fx', () => {
  it.each<[string, BoardDeleteState, readonly unknown[]]>([
    ['idle', idle, []],
    ['confirming', confirming, []],
    ['submitting requested: send the request', requested, [{ kind: 'deleteBoard', board, reason: 'spam' }]],
    ['submitting sent', sent, []],
    ['failed', failed, []],
    ['done requested: forget the board, then go home', done, [{ kind: 'forgetBoard', board }, { kind: 'navigateHome' }]],
    ['done issued', navigated, []],
    ['detached waiting', waiting, []],
    ['detached deleted: forget the board, no navigation', deleted, [{ kind: 'forgetBoard', board }]],
    ['detached settled', settled, []],
  ])('%s', (_name, state, expected) => {
    expect(fx(state)).toEqual(expected);
  });

  it('sends the reason without surrounding spaces', () => {
    expect(fx({ ...requested, input: { reason: '  spam ', typed: 'news' } })).toEqual([{ kind: 'deleteBoard', board, reason: 'spam' }]);
  });
});

describe('canSubmit', () => {
  it.each<[string, BoardDeleteState, boolean]>([
    ['the slug and a reason', confirming, true],
    ['a slug that does not match', unready, false],
    ['the slug in another case', { ...confirming, input: { reason: 'spam', typed: 'NEWS' } }, false],
    ['the slug with spaces around it', { ...confirming, input: { reason: 'spam', typed: ' news' } }, false],
    ['an empty reason', { ...confirming, input: { reason: '', typed: 'news' } }, false],
    ['a blank reason', { ...confirming, input: { reason: '   ', typed: 'news' } }, false],
    ['a reason of 500 characters', { ...confirming, input: { reason: 'a'.repeat(500), typed: 'news' } }, true],
    ['a reason of 501 characters', { ...confirming, input: { reason: 'a'.repeat(501), typed: 'news' } }, false],
    ['a retry after a failure', failed, true],
    ['idle', idle, false],
    ['submitting', sent, false],
    ['done', done, false],
    ['detached', waiting, false],
  ])('%s', (_name, state, expected) => {
    expect(canSubmit(state)).toBe(expected);
  });
});
