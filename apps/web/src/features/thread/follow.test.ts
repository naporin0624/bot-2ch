import { describe, expect, it } from 'vitest';
import { type FollowEvent, type FollowState, fx, initialFollow, transition, unreadCount } from './follow';

const idle: FollowState = { kind: 'following', scroll: 'idle' };
const requested: FollowState = { kind: 'following', scroll: 'requested' };
const started: FollowState = { kind: 'following', scroll: 'started' };
const detached: FollowState = { kind: 'detached', seenNo: 7 };

const atBottom: FollowEvent = { kind: 'atBottom' };
const leftBottom: FollowEvent = { kind: 'leftBottom', lastNo: 12 };
const userScrolled: FollowEvent = { kind: 'userScrolled' };
const postsArrived: FollowEvent = { kind: 'postsArrived' };
const jump: FollowEvent = { kind: 'jump' };
const issued: FollowEvent = { kind: 'issued' };

describe('initialFollow', () => {
  it('starts detached at the last loaded post until the first measurement', () => {
    expect(initialFollow(5)).toEqual({ kind: 'detached', seenNo: 5 });
  });
});

describe('transition', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['following idle + atBottom', idle, atBottom, idle],
    ['following idle + leftBottom', idle, leftBottom, { kind: 'detached', seenNo: 12 }],
    ['following idle + userScrolled', idle, userScrolled, idle],
    ['following idle + postsArrived', idle, postsArrived, requested],
    ['following idle + jump', idle, jump, requested],
    ['following idle + issued', idle, issued, idle],

    ['following requested + atBottom', requested, atBottom, requested],
    ['following requested + leftBottom', requested, leftBottom, requested],
    ['following requested + userScrolled', requested, userScrolled, idle],
    ['following requested + postsArrived', requested, postsArrived, requested],
    ['following requested + jump', requested, jump, requested],
    ['following requested + issued', requested, issued, started],

    ['following started + atBottom', started, atBottom, idle],
    ['following started + leftBottom', started, leftBottom, started],
    ['following started + userScrolled', started, userScrolled, idle],
    ['following started + postsArrived', started, postsArrived, requested],
    ['following started + jump', started, jump, requested],
    ['following started + issued', started, issued, started],

    ['detached + atBottom', detached, atBottom, idle],
    ['detached + leftBottom', detached, leftBottom, detached],
    ['detached + userScrolled', detached, userScrolled, detached],
    ['detached + postsArrived', detached, postsArrived, detached],
    ['detached + jump', detached, jump, requested],
    ['detached + issued', detached, issued, detached],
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
    [requested, jump],
    [requested, leftBottom],
    [started, leftBottom],
    [idle, issued],
    [started, issued],
    [detached, leftBottom],
    [detached, postsArrived],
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
    [{ kind: 'detached', seenNo: 7 }, { kind: 'jump' }],
  ])('builds a new state for a real step (%o, %o)', (state, event) => {
    expect(transition(state, event)).not.toBe(state);
  });

  it('tells a moved seenNo from the same one', () => {
    // leftBottom from detached never moves seenNo, so compare a real detach against following.
    expect(transition({ kind: 'following', scroll: 'idle' }, { kind: 'leftBottom', lastNo: 7 })).toEqual(detached);
  });
});

describe('fx', () => {
  it.each<[FollowState, ReturnType<typeof fx>]>([
    [idle, []],
    [requested, [{ kind: 'scrollToBottom' }]],
    [started, []],
    [detached, []],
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
