import { describe, expect, it } from 'vitest';
import { type FollowEvent, type FollowFocus, type FollowState, fx, initialFollow, transition, unreadCount } from './follow';

const none: FollowFocus = { kind: 'none' };
const idle: FollowState = { kind: 'atTop', scroll: 'idle', focus: none };
const requested: FollowState = { kind: 'atTop', scroll: 'requested', focus: none };
const started: FollowState = { kind: 'atTop', scroll: 'started', focus: none };
const reading: FollowState = { kind: 'reading', seenNo: 7, hold: { kind: 'none' }, residual: 0, focus: none };
const holding: FollowState = { kind: 'reading', seenNo: 7, hold: { kind: 'requested', topNo: 9 }, residual: 0, focus: none };
const leftOver: FollowState = { kind: 'reading', seenNo: 7, hold: { kind: 'none' }, residual: 0.5, focus: none };
const focusOn = (state: FollowState, focus: FollowFocus): FollowState => ({ ...state, focus });
const awaiting: FollowFocus = { kind: 'awaitingOlder' };
const focusPost = (no: number): FollowFocus => ({ kind: 'requested', no });

const seesTop: FollowEvent = { kind: 'seesTop' };
const leftTop: FollowEvent = { kind: 'leftTop', lastNo: 12 };
const userScrolled: FollowEvent = { kind: 'userScrolled' };
const postsArrived: FollowEvent = { kind: 'postsArrived', topNo: 9 };
const jump: FollowEvent = { kind: 'jump', lastNo: 30 };
const olderRequested: FollowEvent = { kind: 'olderRequested' };
const olderMore: FollowEvent = { kind: 'olderShown', no: 50, hasMore: true };
const olderLast: FollowEvent = { kind: 'olderShown', no: 50, hasMore: false };
const olderFailed: FollowEvent = { kind: 'olderFailed' };
const issued: FollowEvent = { kind: 'issued' };
const held: FollowEvent = { kind: 'held', residual: 0.5 };

const jumped = focusOn(requested, focusPost(30));

describe('initialFollow', () => {
  it('starts reading at the last loaded post until the first measurement', () => {
    expect(initialFollow(5)).toEqual({ kind: 'reading', seenNo: 5, hold: { kind: 'none' }, residual: 0, focus: none });
  });
});

describe('transition', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['atTop idle + seesTop', idle, seesTop, idle],
    ['atTop idle + leftTop: the reader scrolled down', idle, leftTop, { kind: 'reading', seenNo: 12, hold: { kind: 'none' }, residual: 0, focus: none }],
    ['atTop idle + userScrolled', idle, userScrolled, idle],
    ['atTop idle + postsArrived: they show at the top', idle, postsArrived, idle],
    ['atTop idle + jump: scroll, and the newest post takes focus', idle, jump, jumped],
    ['atTop idle + issued', idle, issued, idle],

    ['atTop requested + seesTop', requested, seesTop, requested],
    ['atTop requested + leftTop', requested, leftTop, requested],
    ['atTop requested + userScrolled', requested, userScrolled, idle],
    ['atTop requested + postsArrived', requested, postsArrived, requested],
    ['atTop requested + jump', requested, jump, jumped],
    ['atTop requested + issued', requested, issued, started],

    ['atTop started + seesTop: the jump landed', started, seesTop, idle],
    ['atTop started + leftTop: a step of our own scroll', started, leftTop, started],
    ['atTop started + userScrolled: the reader took over', started, userScrolled, idle],
    ['atTop started + postsArrived: no hold mid-jump', started, postsArrived, started],
    ['atTop started + jump', started, jump, jumped],
    ['atTop started + issued', started, issued, started],

    ['reading + seesTop', reading, seesTop, idle],
    ['reading + leftTop', reading, leftTop, reading],
    ['reading + userScrolled', reading, userScrolled, reading],
    ['reading + postsArrived: hold the place below the previous newest', reading, postsArrived, holding],
    ['reading + jump', reading, jump, jumped],
    ['reading + issued', reading, issued, reading],

    ['holding + seesTop', holding, seesTop, idle],
    ['holding + leftTop', holding, leftTop, holding],
    ['holding + userScrolled', holding, userScrolled, holding],
    ['holding + postsArrived', holding, { kind: 'postsArrived', topNo: 11 }, { ...holding, hold: { kind: 'requested', topNo: 11 } }],
    ['holding + jump', holding, jump, jumped],
    ['holding + issued: the hold ran', holding, issued, reading],
    ['holding + held', holding, held, { ...holding, residual: 0.5 }],

    ['reading + held: keep the sub-pixel the scroll could not take', reading, held, leftOver],
    ['atTop + held', idle, held, idle],
    ['a reader scroll drops the sub-pixel', leftOver, userScrolled, reading],
    ['leftTop keeps the sub-pixel', leftOver, leftTop, leftOver],
    ['the next hold keeps the sub-pixel for the effect', leftOver, postsArrived, { ...leftOver, hold: { kind: 'requested', topNo: 9 } }],

    ['olderRequested waits for the page', idle, olderRequested, focusOn(idle, awaiting)],
    ['olderRequested while reading', reading, olderRequested, focusOn(reading, awaiting)],
    ['a page with more left keeps focus on the button', focusOn(reading, awaiting), olderMore, reading],
    ['the last page focuses the post below the button', focusOn(reading, awaiting), olderLast, focusOn(reading, focusPost(50))],
    ['the last page at the top', focusOn(idle, awaiting), olderLast, focusOn(idle, focusPost(50))],
    ['a page nobody waits for', reading, olderLast, reading],
    ['a failed page lets go', focusOn(idle, awaiting), olderFailed, idle],
    ['a failed page nobody waits for', focusOn(idle, focusPost(3)), olderFailed, focusOn(idle, focusPost(3))],
    ['issued takes the focus request once', focusOn(reading, focusPost(1)), issued, reading],
    ['issued takes the scroll and the focus together', jumped, issued, started],
    ['issued keeps waiting for the older page', focusOn(requested, awaiting), issued, focusOn(started, awaiting)],
    ['leaving the top keeps the focus part', focusOn(idle, awaiting), leftTop, { kind: 'reading', seenNo: 12, hold: { kind: 'none' }, residual: 0, focus: awaiting }],
    ['seesTop keeps the focus part', focusOn(reading, awaiting), seesTop, focusOn(idle, awaiting)],
    ['posts arriving never move focus', focusOn(reading, awaiting), postsArrived, focusOn(holding, awaiting)],
  ])('%s', (_name, state, event, expected) => {
    expect(transition(state, event)).toEqual(expected);
  });
});

describe('transition identity', () => {
  it.each<[FollowState, FollowEvent]>([
    [idle, seesTop],
    [requested, seesTop],
    [idle, userScrolled],
    [idle, postsArrived],
    [started, postsArrived],
    [requested, leftTop],
    [started, leftTop],
    [idle, issued],
    [started, issued],
    [reading, leftTop],
    [reading, userScrolled],
    [reading, issued],
    [holding, leftTop],
    [idle, olderMore],
    [idle, olderLast],
    [idle, olderFailed],
    [focusOn(idle, awaiting), olderRequested],
    [focusOn(idle, focusPost(3)), olderMore],
    [focusOn(idle, focusPost(3)), olderFailed],
  ])('keeps the same object for a no-op step (%o, %o)', (state, event) => {
    expect(transition(state, event)).toBe(state);
  });

  it.each<[FollowState, FollowEvent]>([
    [reading, postsArrived],
    [started, jump],
    [started, userScrolled],
    [requested, issued],
    [idle, leftTop],
    [reading, seesTop],
    [holding, issued],
    [requested, jump],
  ])('builds a new state for a real step (%o, %o)', (state, event) => {
    expect(transition(state, event)).not.toBe(state);
  });
});

describe('fx', () => {
  it.each<[FollowState, ReturnType<typeof fx>]>([
    [idle, []],
    [requested, [{ kind: 'scrollToTop' }]],
    [started, []],
    [reading, []],
    [holding, [{ kind: 'holdPosition', topNo: 9, residual: 0 }]],
    [{ ...holding, residual: -0.25 }, [{ kind: 'holdPosition', topNo: 9, residual: -0.25 }]],
    [focusOn(reading, awaiting), []],
    [focusOn(reading, focusPost(1)), [{ kind: 'focusPost', no: 1 }]],
    [jumped, [{ kind: 'scrollToTop' }, { kind: 'focusPost', no: 30 }]],
  ])('%o', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});

describe('unreadCount', () => {
  it('is 0 at the top', () => {
    expect(unreadCount(idle, 30)).toBe(0);
  });

  it('counts the posts after the one seen when the reader left the top', () => {
    expect(unreadCount(reading, 10)).toBe(3);
  });

  it('is never negative', () => {
    expect(unreadCount(reading, 7)).toBe(0);
    expect(unreadCount(reading, 6)).toBe(0);
  });
});
