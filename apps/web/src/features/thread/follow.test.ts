import { describe, expect, it } from 'vitest';
import { type FollowEvent, type FollowFocus, type FollowState, fx, initialFollow, readerInputOf, transition, unreadCount } from './follow';

const none: FollowFocus = { kind: 'none' };
const idle: FollowState = { kind: 'atTop', scroll: 'idle', focus: none };
const requested: FollowState = { kind: 'atTop', scroll: 'requested', focus: none };
const started: FollowState = { kind: 'atTop', scroll: 'started', focus: none };
const reading: FollowState = { kind: 'reading', seenNo: 7, hold: { kind: 'none' }, residual: 0, movedBy: 'reader', focus: none };
const holding: FollowState = { ...reading, hold: { kind: 'requested' } };
const leftOver: FollowState = { ...reading, residual: 0.5 };
const tabbed: FollowState = { ...reading, movedBy: 'focus' };
const focusOn = (state: FollowState, focus: FollowFocus): FollowState => ({ ...state, focus });
const awaiting: FollowFocus = { kind: 'awaitingOlder' };
const focusPost = (no: number): FollowFocus => ({ kind: 'requested', no });

const seesTop: FollowEvent = { kind: 'seesTop', lastNo: 10 };
const seesTopAllRead: FollowEvent = { kind: 'seesTop', lastNo: 7 };
const leftTop: FollowEvent = { kind: 'leftTop', lastNo: 12, down: false };
const leftDown: FollowEvent = { kind: 'leftTop', lastNo: 12, down: true };
const scrolled: FollowEvent = { kind: 'userScrolled', input: 'scroll' };
const pressed: FollowEvent = { kind: 'userScrolled', input: 'press' };
const tab: FollowEvent = { kind: 'userScrolled', input: 'focus' };
const layoutChanged: FollowEvent = { kind: 'layoutChanged' };
const jump: FollowEvent = { kind: 'jump', lastNo: 30 };
const olderRequested: FollowEvent = { kind: 'olderRequested' };
const olderMore: FollowEvent = { kind: 'olderShown', no: 50, hasMore: true };
const olderLast: FollowEvent = { kind: 'olderShown', no: 50, hasMore: false };
const olderFailed: FollowEvent = { kind: 'olderFailed' };
const issued: FollowEvent = { kind: 'issued' };
const held: FollowEvent = { kind: 'held', residual: 0.5 };

const jumped = focusOn(requested, focusPost(30));
const left = (focus: FollowFocus = none): FollowState => ({ kind: 'reading', seenNo: 12, hold: { kind: 'none' }, residual: 0, movedBy: 'reader', focus });

describe('initialFollow', () => {
  it('starts reading at the last loaded post until the first measurement', () => {
    expect(initialFollow(5)).toEqual({ kind: 'reading', seenNo: 5, hold: { kind: 'none' }, residual: 0, movedBy: 'reader', focus: none });
  });
});

describe('transition', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['atTop idle + seesTop', idle, seesTop, idle],
    ['atTop idle + leftTop: the reader scrolled down', idle, leftTop, left()],
    ['atTop idle + scroll input', idle, scrolled, idle],
    ['atTop idle + layoutChanged: new posts show at the top', idle, layoutChanged, idle],
    ['atTop idle + jump: scroll, and the newest post takes focus', idle, jump, jumped],
    ['atTop idle + issued', idle, issued, idle],

    ['atTop requested + seesTop', requested, seesTop, requested],
    ['atTop requested + leftTop', requested, leftTop, requested],
    ['atTop requested + scroll input', requested, scrolled, idle],
    ['atTop requested + layoutChanged', requested, layoutChanged, requested],
    ['atTop requested + jump', requested, jump, jumped],
    ['atTop requested + issued', requested, issued, started],

    ['atTop started + seesTop: the jump landed', started, seesTop, idle],
    ['atTop started + leftTop moving up: a step of our own scroll', started, leftTop, started],
    ['atTop started + leftTop moving down: the reader dragged the page', started, leftDown, left()],
    ['atTop started + scroll input: the reader took over', started, scrolled, idle],
    ['atTop started + Tab: the browser scrolls to the focus', started, tab, idle],
    ['atTop started + a press: a click does not stop the jump', started, pressed, started],
    ['atTop started + layoutChanged: no hold mid-jump', started, layoutChanged, started],
    ['atTop started + jump', started, jump, jumped],
    ['atTop started + issued', started, issued, started],

    ['reading + seesTop', reading, seesTop, idle],
    ['reading + leftTop: the count stays from where the reader left the top', reading, leftDown, reading],
    ['reading + scroll input', reading, scrolled, reading],
    ['reading + a press', reading, pressed, reading],
    ['reading + Tab: the next top is reached by focus', reading, tab, tabbed],
    ['reading + layoutChanged: hold the place', reading, layoutChanged, holding],
    ['reading + jump', reading, jump, jumped],
    ['reading + issued', reading, issued, reading],

    ['Tab reaching the top keeps the badge', tabbed, seesTop, tabbed],
    ['Tab reaching the top with nothing unread is the top: new posts show there', tabbed, seesTopAllRead, idle],
    ['a scroll after Tab is the reader again', tabbed, scrolled, reading],
    ['a press after Tab is the reader again', tabbed, pressed, reading],
    ['Tab at the top still holds the place', tabbed, layoutChanged, { ...tabbed, hold: { kind: 'requested' } }],
    ['the badge still jumps after Tab', tabbed, jump, jumped],

    ['holding + seesTop', holding, seesTop, idle],
    ['holding + leftTop', holding, leftTop, holding],
    ['holding + scroll input', holding, scrolled, holding],
    ['holding + layoutChanged', holding, layoutChanged, holding],
    ['holding + jump', holding, jump, jumped],
    ['holding + issued: the hold ran', holding, issued, reading],
    ['holding + held', holding, held, { ...holding, residual: 0.5 }],

    ['reading + held: keep the sub-pixel the scroll could not take', reading, held, leftOver],
    ['atTop + held', idle, held, idle],
    ['a reader scroll drops the sub-pixel', leftOver, scrolled, reading],
    ['Tab drops the sub-pixel', leftOver, tab, tabbed],
    ['leftTop keeps the sub-pixel', leftOver, leftTop, leftOver],
    ['the next hold keeps the sub-pixel for the effect', leftOver, layoutChanged, { ...leftOver, hold: { kind: 'requested' } }],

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
    ['leaving the top keeps the focus part', focusOn(idle, awaiting), leftTop, left(awaiting)],
    ['seesTop keeps the focus part', focusOn(reading, awaiting), seesTop, focusOn(idle, awaiting)],
    ['a layout change never moves focus', focusOn(reading, awaiting), layoutChanged, focusOn(holding, awaiting)],
  ])('%s', (_name, state, event, expected) => {
    expect(transition(state, event)).toEqual(expected);
  });
});

describe('transition identity', () => {
  it.each<[FollowState, FollowEvent]>([
    [idle, seesTop],
    [requested, seesTop],
    [idle, scrolled],
    [idle, layoutChanged],
    [started, layoutChanged],
    [started, pressed],
    [requested, leftTop],
    [started, leftTop],
    [idle, issued],
    [started, issued],
    [reading, leftTop],
    [reading, scrolled],
    [reading, pressed],
    [tabbed, tab],
    [tabbed, seesTop],
    [reading, issued],
    [holding, leftTop],
    [holding, layoutChanged],
    [leftOver, held],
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
    [reading, layoutChanged],
    [started, jump],
    [started, scrolled],
    [requested, issued],
    [idle, leftTop],
    [reading, seesTop],
    [reading, tab],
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
    [holding, [{ kind: 'holdPosition', residual: 0 }]],
    [{ ...holding, residual: -0.25 }, [{ kind: 'holdPosition', residual: -0.25 }]],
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
    expect(unreadCount(tabbed, 10)).toBe(3);
  });

  it('is never negative', () => {
    expect(unreadCount(reading, 7)).toBe(0);
    expect(unreadCount(reading, 6)).toBe(0);
  });
});

describe('readerInputOf', () => {
  it.each<[string, { readonly type: string; readonly key?: string }, ReturnType<typeof readerInputOf>]>([
    ['the wheel scrolls', { type: 'wheel' }, 'scroll'],
    ['a touch scrolls', { type: 'touchstart' }, 'scroll'],
    ['Tab moves focus', { type: 'keydown', key: 'Tab' }, 'focus'],
    ...['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].map((key): [string, { type: string; key: string }, 'scroll'] => [`${key} scrolls`, { type: 'keydown', key }, 'scroll']),
    ['another key is a press', { type: 'keydown', key: 'Enter' }, 'press'],
    ['a pointer is a press', { type: 'pointerdown' }, 'press'],
  ])('%s', (_name, event, input) => {
    expect(readerInputOf(event)).toBe(input);
  });
});
