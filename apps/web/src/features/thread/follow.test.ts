import { describe, expect, it } from 'vitest';
import { type FollowEvent, type FollowFocus, type FollowState, fx, initialFollow, transition, unreadCount } from './follow';

const none: FollowFocus = { kind: 'none' };
const idle: FollowState = { kind: 'following', scroll: 'idle', focus: none };
const requested: FollowState = { kind: 'following', scroll: 'requested', focus: none };
const started: FollowState = { kind: 'following', scroll: 'started', focus: none };
const detached: FollowState = { kind: 'detached', seenNo: 7, focus: none };
const focusOn = (state: FollowState, focus: FollowFocus): FollowState => ({ ...state, focus });
const awaiting: FollowFocus = { kind: 'awaitingOlder' };
const focusPost = (no: number): FollowFocus => ({ kind: 'requested', no });

const atBottom: FollowEvent = { kind: 'atBottom' };
const leftBottom: FollowEvent = { kind: 'leftBottom', lastNo: 12 };
const userScrolled: FollowEvent = { kind: 'userScrolled' };
const postsArrived: FollowEvent = { kind: 'postsArrived' };
const jump: FollowEvent = { kind: 'jump', lastNo: 30 };
const olderRequested: FollowEvent = { kind: 'olderRequested' };
const olderMore: FollowEvent = { kind: 'olderShown', firstNo: 51, hasMore: true };
const olderLast: FollowEvent = { kind: 'olderShown', firstNo: 1, hasMore: false };
const olderFailed: FollowEvent = { kind: 'olderFailed' };
const issued: FollowEvent = { kind: 'issued' };

describe('initialFollow', () => {
  it('starts detached at the last loaded post until the first measurement', () => {
    expect(initialFollow(5)).toEqual({ kind: 'detached', seenNo: 5, focus: none });
  });
});

describe('transition', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['following idle + atBottom', idle, atBottom, idle],
    ['following idle + leftBottom', idle, leftBottom, { kind: 'detached', seenNo: 12, focus: none }],
    ['following idle + userScrolled', idle, userScrolled, idle],
    ['following idle + postsArrived', idle, postsArrived, requested],
    ['following idle + jump: scroll, and the newest post takes focus', idle, jump, focusOn(requested, focusPost(30))],
    ['following idle + issued', idle, issued, idle],

    ['following requested + atBottom', requested, atBottom, requested],
    ['following requested + leftBottom', requested, leftBottom, requested],
    ['following requested + userScrolled', requested, userScrolled, idle],
    ['following requested + postsArrived', requested, postsArrived, requested],
    ['following requested + jump: scroll, and the newest post takes focus', requested, jump, focusOn(requested, focusPost(30))],
    ['following requested + issued', requested, issued, started],

    ['following started + atBottom', started, atBottom, idle],
    ['following started + leftBottom', started, leftBottom, started],
    ['following started + userScrolled', started, userScrolled, idle],
    ['following started + postsArrived', started, postsArrived, requested],
    ['following started + jump: scroll, and the newest post takes focus', started, jump, focusOn(requested, focusPost(30))],
    ['following started + issued', started, issued, started],

    ['detached + atBottom', detached, atBottom, idle],
    ['detached + leftBottom', detached, leftBottom, detached],
    ['detached + userScrolled', detached, userScrolled, detached],
    ['detached + postsArrived', detached, postsArrived, detached],
    ['detached + jump: scroll, and the newest post takes focus', detached, jump, focusOn(requested, focusPost(30))],
    ['detached + issued', detached, issued, detached],

    ['olderRequested waits for the page', idle, olderRequested, focusOn(idle, awaiting)],
    ['olderRequested while detached', detached, olderRequested, focusOn(detached, awaiting)],
    ['a page with more left keeps focus on the button', focusOn(detached, awaiting), olderMore, detached],
    ['the last page focuses its first post', focusOn(detached, awaiting), olderLast, focusOn(detached, focusPost(1))],
    ['the last page while following', focusOn(idle, awaiting), olderLast, focusOn(idle, focusPost(1))],
    ['a failed page lets go', focusOn(idle, awaiting), olderFailed, idle],
    ['issued takes the focus request once', focusOn(detached, focusPost(1)), issued, detached],
    ['issued takes the scroll and the focus together', focusOn(requested, focusPost(30)), issued, started],
    ['issued keeps waiting for the older page', focusOn(requested, awaiting), issued, focusOn(started, awaiting)],
    ['scrolling keeps the focus part', focusOn(idle, awaiting), leftBottom, { kind: 'detached', seenNo: 12, focus: awaiting }],
    ['atBottom keeps the focus part', focusOn(detached, awaiting), atBottom, focusOn(idle, awaiting)],
    ['posts arriving never move focus', focusOn(idle, awaiting), postsArrived, focusOn(requested, awaiting)],
  ])('%s', (_name, state, event, expected) => {
    expect(transition(state, event)).toEqual(expected);
  });
});

describe('transition identity', () => {
  it.each<[FollowState, FollowEvent]>([
    [idle, atBottom],
    [requested, atBottom],
    [idle, userScrolled],
    [requested, postsArrived],
    [requested, leftBottom],
    [started, leftBottom],
    [idle, issued],
    [started, issued],
    [detached, leftBottom],
    [detached, postsArrived],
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
    [idle, postsArrived],
    [started, jump],
    [started, userScrolled],
    [requested, issued],
    [idle, leftBottom],
    [detached, atBottom],
    [
      { kind: 'detached', seenNo: 7, focus: none },
      { kind: 'jump', lastNo: 7 },
    ],
    [requested, jump],
  ])('builds a new state for a real step (%o, %o)', (state, event) => {
    expect(transition(state, event)).not.toBe(state);
  });

  it('tells a moved seenNo from the same one', () => {
    // leftBottom from detached never moves seenNo, so compare a real detach against following.
    expect(transition({ kind: 'following', scroll: 'idle', focus: none }, { kind: 'leftBottom', lastNo: 7 })).toEqual(detached);
  });
});

describe('fx', () => {
  it.each<[FollowState, ReturnType<typeof fx>]>([
    [idle, []],
    [requested, [{ kind: 'scrollToBottom' }]],
    [started, []],
    [detached, []],
    [focusOn(detached, awaiting), []],
    [focusOn(detached, focusPost(1)), [{ kind: 'focusPost', no: 1 }]],
    [focusOn(requested, focusPost(30)), [{ kind: 'scrollToBottom' }, { kind: 'focusPost', no: 30 }]],
  ])('%o', (state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});

describe('unreadCount', () => {
  it('is 0 while following', () => {
    expect(unreadCount(idle, 30)).toBe(0);
  });

  it('counts the posts after the one seen when the reader left the end', () => {
    expect(unreadCount(detached, 10)).toBe(3);
  });

  it('is never negative', () => {
    expect(unreadCount(detached, 7)).toBe(0);
    expect(unreadCount(detached, 6)).toBe(0);
  });
});
