import { describe, expect, it } from 'vitest';
import { type FollowEffect, type FollowEvent, type FollowFocus, type FollowState, type ReadingJump, fx, initialFollow, readerInputOf, seenNoOf, transition, unreadCount } from './follow';

const NO_FOCUS: FollowFocus = { kind: 'none' };
const IDLE: ReadingJump = { kind: 'idle' };
const AWAITING: ReadingJump = { kind: 'awaitingLatest', load: 'requested' };
const LOADING: ReadingJump = { kind: 'awaitingLatest', load: 'issued' };
const toPost = (no: number): ReadingJump => ({ kind: 'requested', no });
const moveTo = (no: number, align: 'post' | 'page' = 'post'): ReadingJump => ({ kind: 'moveRequested', no, align });
const STARTED: ReadingJump = { kind: 'started' };

type Following = Extract<FollowState, { kind: 'following' }>;
type Reading = Extract<FollowState, { kind: 'reading' }>;

const following = (scroll: Following['scroll'] = 'idle', patch: Partial<Omit<Following, 'kind' | 'scroll'>> = {}): FollowState => ({
  kind: 'following',
  scroll,
  hold: { kind: 'none' },
  residual: 0,
  focus: NO_FOCUS,
  ...patch,
});
const reading = (seenNo: number, jump: ReadingJump = IDLE, patch: Partial<Omit<Reading, 'kind' | 'seenNo' | 'jump'>> = {}): FollowState => ({
  kind: 'reading',
  seenNo,
  jump,
  hold: { kind: 'none' },
  residual: 0,
  autoRead: { kind: 'none' },
  focus: NO_FOCUS,
  ...patch,
});
const HOLD = { hold: { kind: 'requested' } } as const;
const focusOn = (no: number) => ({ focus: { kind: 'requested', no } }) as const;
const awaitingGap = { focus: { kind: 'awaitingGap', from: 51, to: 850 } } as const;

const SEES_END: FollowEvent = { kind: 'seesEnd' };
const leftEnd = (lastNo: number, up = false): FollowEvent => ({ kind: 'leftEnd', lastNo, up });
const SCROLL: FollowEvent = { kind: 'userScrolled', input: 'scroll' };
const PRESS: FollowEvent = { kind: 'userScrolled', input: 'press' };
const ARRIVED: FollowEvent = { kind: 'postsArrived' };
const LAYOUT: FollowEvent = { kind: 'layoutChanged' };
const SETTLED: FollowEvent = { kind: 'scrollSettled' };
const ISSUED: FollowEvent = { kind: 'issued' };
const held = (residual: number): FollowEvent => ({ kind: 'held', residual });
const jumpUnread = (no: number, lastNo: number): FollowEvent => ({ kind: 'jumpUnread', no, lastNo });
const jumpLatest = (lastNo: number, loaded: boolean): FollowEvent => ({ kind: 'jumpLatest', lastNo, loaded });
const latestShown = (lastNo: number): FollowEvent => ({ kind: 'latestShown', lastNo });
const LATEST_FAILED: FollowEvent = { kind: 'latestFailed' };
const GAP_REQUESTED: FollowEvent = { kind: 'gapRequested', from: 51, to: 850 };
const gapsShown = (...gaps: [number, number][]): FollowEvent => ({ kind: 'gapsShown', gaps: gaps.map(([from, to]) => ({ from, to })) });
const GAP_FAILED: FollowEvent = { kind: 'gapFailed' };
const approached = (fromBelow: boolean): FollowEvent => ({ kind: 'gapApproached', to: 850, fromBelow });
const AUTO = { autoRead: { kind: 'requested', to: 850 } } as const;
const AWAIT_POST: ReadingJump = { kind: 'awaitingPost', no: 500, align: 'post', load: 'requested' };
const LOADING_POST: ReadingJump = { kind: 'awaitingPost', no: 500, align: 'post', load: 'issued' };
/** The post is past the thread's end as this page knows it: a pull may still bring it. */
const awaitArrival = (no: number, align: 'post' | 'page' = 'post'): ReadingJump => ({ kind: 'awaitingArrival', no, align });
const jumpPost = (no: number, where: 'loaded' | 'gap' | 'later' | 'absent', lastNo = 9): FollowEvent => ({ kind: 'jumpPost', no, align: 'post', lastNo, where });
/** 先頭へ. */
const jumpTop = (where: 'loaded' | 'gap'): FollowEvent => ({ kind: 'jumpPost', no: 1, align: 'page', lastNo: 9, where });
const awaitTop = (load: 'requested' | 'issued'): ReadingJump => ({ kind: 'awaitingPost', no: 1, align: 'page', load });
const postsShown = (...nos: number[]): FollowEvent => ({ kind: 'postsShown', nos });
const POST_FAILED: FollowEvent = { kind: 'postFailed' };

describe('initialFollow', () => {
  it('reads at the thread end the page opened with until the first measurement', () => {
    expect(initialFollow(900)).toEqual(reading(900));
  });
});

describe('transition: following (at the end with the newest post loaded)', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['seesEnd lands our scroll', following('started'), SEES_END, following('idle')],
    ['seesEnd while idle stays', following('idle'), SEES_END, following('idle')],
    ['seesEnd keeps a scroll not yet issued', following('requested'), SEES_END, following('requested')],
    ['leftEnd while idle: the reader left, the count starts at lastNo', following('idle'), leftEnd(7), reading(7)],
    ['leftEnd keeps a residual-free reading and the focus', following('idle', { residual: 0.4, ...awaitingGap }), leftEnd(7), reading(7, IDLE, awaitingGap)],
    ['leftEnd while our scroll runs is that scroll', following('started'), leftEnd(7), following('started')],
    ['leftEnd moving up while our scroll runs is the reader dragging', following('started'), leftEnd(7, true), reading(7)],
    ['a reader scroll cancels our scroll and drops the residual', following('started', { residual: 0.3 }), SCROLL, following('idle')],
    ['a reader scroll while idle with no residual changes nothing', following('idle'), SCROLL, following('idle')],
    ['a reader scroll cancels our scroll with no residual', following('started'), SCROLL, following('idle')],
    ['a reader scroll while idle drops the residual', following('idle', { residual: 0.3 }), SCROLL, following('idle')],
    ['a press does not cancel our scroll', following('started'), PRESS, following('started')],
    ['posts arriving request a scroll to the end', following('idle'), ARRIVED, following('requested')],
    ['posts arriving mid-scroll aim at the new end', following('started'), ARRIVED, following('requested')],
    ['a layout change while idle holds the place', following('idle'), LAYOUT, following('idle', HOLD)],
    ['a layout change while our scroll runs re-aims it at the new end (no hold)', following('started'), LAYOUT, following('requested')],
    ['a layout change before our scroll is issued keeps it requested', following('requested'), LAYOUT, following('requested')],
    ['a layout change with a hold pending stays', following('idle', HOLD), LAYOUT, following('idle', HOLD)],
    ['held keeps the residual', following('idle'), held(0.25), following('idle', { residual: 0.25 })],
    ['scrollSettled ends our scroll', following('started'), SETTLED, following('idle')],
    ['scrollSettled while idle stays', following('idle'), SETTLED, following('idle')],
    ['jumpUnread has nothing to count here', following('idle'), jumpUnread(5, 9), following('idle')],
    ['jumpLatest with the newest loaded scrolls to the end and focuses it', following('idle'), jumpLatest(9, true), following('requested', focusOn(9))],
    ['jumpLatest without the newest reads the tail first', following('idle'), jumpLatest(9, false), reading(9, AWAITING)],
    ['latestShown with nothing asked stays', following('idle'), latestShown(9), following('idle')],
    ['latestFailed with nothing asked stays', following('idle'), LATEST_FAILED, following('idle')],
    ['issued starts the requested scroll and clears hold and focus', following('requested', { ...HOLD, ...focusOn(9) }), ISSUED, following('started')],
    ['issued with nothing requested stays', following('started'), ISSUED, following('started')],
    ['issued starts a requested scroll', following('requested'), ISSUED, following('started')],
    ['issued after a hold keeps the scroll idle', following('idle', HOLD), ISSUED, following('idle')],
  ])('%s', (_, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });
});

describe('transition: reading (above the end)', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['seesEnd: the reader reached the end', reading(5, IDLE, { residual: 0.5 }), SEES_END, following('idle')],
    ['seesEnd ends our jump too, keeping the focus', reading(5, STARTED, awaitingGap), SEES_END, following('idle', awaitingGap)],
    ['leftEnd keeps the count', reading(5), leftEnd(9), reading(5)],
    ['leftEnd moving up while our jump runs is the reader dragging', reading(5, STARTED), leftEnd(9, true), reading(5)],
    ['leftEnd moving up cancels a jump not yet issued', reading(5, toPost(6)), leftEnd(9, true), reading(5)],
    ['leftEnd moving up keeps a pending tail read (a hold may move up)', reading(5, LOADING), leftEnd(9, true), reading(5, LOADING)],
    ['leftEnd moving down keeps our jump', reading(5, STARTED), leftEnd(9), reading(5, STARTED)],
    ['a reader scroll cancels our jump and drops the residual', reading(5, STARTED, { residual: 0.3 }), SCROLL, reading(5)],
    ['a reader scroll cancels a pending tail read', reading(5, LOADING), SCROLL, reading(5)],
    ['a reader scroll with nothing pending stays', reading(5), SCROLL, reading(5)],
    ['a reader scroll drops the residual', reading(5, IDLE, { residual: 0.3 }), SCROLL, reading(5)],
    ['a press keeps our jump', reading(5, STARTED), PRESS, reading(5, STARTED)],
    ['posts arriving hold the place', reading(5), ARRIVED, reading(5, IDLE, HOLD)],
    ['posts arriving hold while the tail is read', reading(5, LOADING), ARRIVED, reading(5, LOADING, HOLD)],
    ['posts arriving during our jump do not hold', reading(5, STARTED), ARRIVED, reading(5, STARTED)],
    ['posts arriving with a hold pending stay', reading(5, IDLE, HOLD), ARRIVED, reading(5, IDLE, HOLD)],
    ['a layout change holds the place', reading(5), LAYOUT, reading(5, IDLE, HOLD)],
    ['a layout change during our jump does not hold', reading(5, toPost(6)), LAYOUT, reading(5, toPost(6))],
    ['held keeps the residual', reading(5), held(-0.5), reading(5, IDLE, { residual: -0.5 })],
    ['held with the same residual stays', reading(5, IDLE, { residual: 0.5 }), held(0.5), reading(5, IDLE, { residual: 0.5 })],
    ['scrollSettled ends our jump', reading(5, STARTED), SETTLED, reading(5)],
    ['scrollSettled keeps a pending tail read', reading(5, LOADING), SETTLED, reading(5, LOADING)],
    ['jumpUnread scrolls to the first unread, focuses it and clears the count', reading(5, IDLE, HOLD), jumpUnread(6, 9), reading(9, toPost(6), focusOn(6))],
    ['jumpLatest with the newest loaded follows at once', reading(5), jumpLatest(9, true), following('requested', focusOn(9))],
    ['jumpLatest without the newest asks for the tail', reading(5), jumpLatest(9, false), reading(5, AWAITING)],
    ['jumpLatest again while the tail is read keeps the read', reading(5, LOADING), jumpLatest(9, false), reading(5, LOADING)],
    ['latestShown after Latest follows and focuses the newest', reading(5, LOADING), latestShown(12), following('requested', focusOn(12))],
    ['latestShown not asked for (a pull reached the end) stays', reading(5), latestShown(12), reading(5)],
    ['latestFailed ends the wait', reading(5, LOADING), LATEST_FAILED, reading(5)],
    ['latestFailed not asked for stays', reading(5, STARTED), LATEST_FAILED, reading(5, STARTED)],
    ['issued starts our jump and clears the hold', reading(5, toPost(6), HOLD), ISSUED, reading(5, STARTED)],
    ['issued marks the tail read as issued', reading(5, AWAITING), ISSUED, reading(5, LOADING)],
    ['issued with nothing requested stays', reading(5, LOADING), ISSUED, reading(5, LOADING)],
    ['issued while our jump runs stays', reading(5, STARTED), ISSUED, reading(5, STARTED)],
    ['issued after a hold clears it', reading(5, IDLE, HOLD), ISSUED, reading(5)],
  ])('%s', (_, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });
});

describe('transition: focus of the gap buttons (both variants)', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['a press waits for its gap', reading(5), GAP_REQUESTED, reading(5, IDLE, awaitingGap)],
    ['a press while following waits too', following('idle'), GAP_REQUESTED, following('idle', awaitingGap)],
    ['the gap closed: focus the post where the marker was', reading(5, IDLE, awaitingGap), gapsShown(), reading(5, IDLE, focusOn(51))],
    ['the gap closed while another is left', following('idle', awaitingGap), gapsShown([900, 950]), following('idle', focusOn(51))],
    ['the gap shrank: the button is still there', reading(5, IDLE, awaitingGap), gapsShown([101, 850]), reading(5)],
    ['the gap shrank from its end', reading(5, IDLE, awaitingGap), gapsShown([51, 800]), reading(5)],
    ['a gap overlapping only the start counts', reading(5, IDLE, awaitingGap), gapsShown([1, 51]), reading(5)],
    ['a gap overlapping only the end counts', reading(5, IDLE, awaitingGap), gapsShown([850, 851]), reading(5)],
    ['a gap wholly before the pressed one is another gap', reading(5, IDLE, awaitingGap), gapsShown([1, 40]), reading(5, IDLE, focusOn(51))],
    ['gaps shown without a press change nothing', reading(5), gapsShown(), reading(5)],
    ['a failed read drops the wait', reading(5, IDLE, awaitingGap), GAP_FAILED, reading(5)],
    ['a failure without a press changes nothing', reading(5, IDLE, focusOn(3)), GAP_FAILED, reading(5, IDLE, focusOn(3))],
    ['issued takes a requested focus', reading(5, IDLE, focusOn(51)), ISSUED, reading(5)],
    ['issued keeps a wait', reading(5, IDLE, awaitingGap), ISSUED, reading(5, IDLE, awaitingGap)],
  ])('%s', (_, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });

  it.each<[string, FollowState, FollowEvent]>([
    ['following idle sees the end', following('idle'), SEES_END],
    ['following mid-scroll leaves the end', following('started'), leftEnd(9)],
    ['following presses', following('started'), PRESS],
    ['following scrolls with nothing to cancel', following('idle'), SCROLL],
    ['following holds again', following('idle', HOLD), LAYOUT],
    ['following holds the same residual', following('idle', { residual: 0.5 }), held(0.5)],
    ['following settles while idle', following('idle'), SETTLED],
    ['reading leaves the end', reading(5), leftEnd(9)],
    ['reading moves up with nothing running', reading(5), leftEnd(9, true)],
    ['reading presses', reading(5, STARTED), PRESS],
    ['reading scrolls with nothing to cancel', reading(5), SCROLL],
    ['reading holds again', reading(5, IDLE, HOLD), LAYOUT],
    ['reading settles while idle', reading(5), SETTLED],
    ['reading issued with nothing requested', reading(5, LOADING), ISSUED],
    ['following issued with nothing requested', following('started'), ISSUED],
    ['a gap failure without a press', reading(5), GAP_FAILED],
    ['gaps shown without a press', reading(5), gapsShown()],
    ['a marker on screen', reading(5), approached(false)],
    ['a marker passed by our jump', reading(5, STARTED), approached(true)],
    ['a marker while following', following('started'), approached(true)],
  ])('returns the same object when nothing changes (%s), so scroll events do not re-render', (_, state, event) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('transition: reading on by itself (a gap marker near the viewport)', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['the reader scrolled down onto the marker: read the next page', reading(5), approached(true), reading(5, IDLE, AUTO)],
    ['a marker already on screen (a commit, a hold, coming up from the tail) is not read', reading(5), approached(false), reading(5)],
    ['our jump to a post passing it is not the reader', reading(5, STARTED), approached(true), reading(5, STARTED)],
    ['a jump not yet issued is not the reader either', reading(5, toPost(6)), approached(true), reading(5, toPost(6))],
    ['Latest reading the tail is not the reader', reading(5, LOADING), approached(true), reading(5, LOADING)],
    ['following (our scroll to the end passing it) never reads on', following('started'), approached(true), following('started')],
    ['following idle has no marker below', following('idle'), approached(true), following('idle')],
    ['issued takes the request (one read per approach)', reading(5, IDLE, AUTO), ISSUED, reading(5)],
  ])('%s', (_, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });
});

describe('transition: a jump to a post (>>N Go to post, #res-N on open)', () => {
  it.each<[string, FollowState, FollowEvent, FollowState]>([
    ['from the end to a loaded post: read from there, move to it and focus it', following('idle'), jumpPost(4, 'loaded', 9), reading(9, moveTo(4), focusOn(4))],
    ['from the end to a post in a gap: wait for its read, keep counting from the end', following('idle', awaitingGap), jumpPost(500, 'gap', 990), reading(990, AWAIT_POST, awaitingGap)],
    ['reading, to a loaded post: the count stays', reading(5), jumpPost(4, 'loaded'), reading(5, moveTo(4), focusOn(4))],
    ['reading, to a post in a gap: the count stays', reading(5, STARTED), jumpPost(500, 'gap'), reading(5, AWAIT_POST)],
    ['a new jump replaces a waiting one', reading(5, LOADING_POST), jumpPost(4, 'loaded'), reading(5, moveTo(4), focusOn(4))],
    ['a jump replaces Latest waiting for the tail', reading(5, LOADING), jumpPost(500, 'gap'), reading(5, AWAIT_POST)],
    ['a post outside the thread changes nothing (following)', following('idle'), jumpPost(0, 'absent'), following('idle')],
    ['a post outside the thread changes nothing (reading)', reading(5, LOADING_POST), jumpPost(0, 'absent'), reading(5, LOADING_POST)],
    ['to the top of the page with post 1 loaded: move there and focus post 1', reading(5), jumpTop('loaded'), reading(5, moveTo(1, 'page'), focusOn(1))],
    ['to the top of the page with post 1 in a gap: wait for its read', reading(5), jumpTop('gap'), reading(5, awaitTop('requested'))],
    ['post 1 shown: to the top of the page, not to the post', reading(5, awaitTop('issued')), postsShown(1, 2), reading(5, moveTo(1, 'page'), focusOn(1))],
    ['issued marks the jump read as issued', reading(5, AWAIT_POST), ISSUED, reading(5, LOADING_POST)],
    ['issued while the jump read runs stays', reading(5, LOADING_POST), ISSUED, reading(5, LOADING_POST)],
    ['the post shown: move to it and focus it', reading(5, LOADING_POST), postsShown(1, 500, 501), reading(5, moveTo(500), focusOn(500))],
    ['issued: the move ran at once (nothing keeps running)', reading(5, moveTo(500), focusOn(500)), ISSUED, reading(5)],
    ['a layout change right after the move holds the place', reading(5, moveTo(500)), LAYOUT, reading(5, moveTo(500), HOLD)],
    ['moving up keeps a move not yet issued', reading(5, moveTo(500)), leftEnd(9, true), reading(5, moveTo(500))],
    ['other posts shown: keep waiting', reading(5, LOADING_POST), postsShown(1, 2, 499), reading(5, LOADING_POST)],
    ['posts shown with no jump waiting change nothing', reading(5), postsShown(500), reading(5)],
    ['posts shown while our scroll to that post is requested change nothing', reading(5, toPost(500)), postsShown(500), reading(5, toPost(500))],
    ['posts shown while following change nothing', following('idle'), postsShown(500), following('idle')],
    ['the jump read failed: stop waiting', reading(5, LOADING_POST), POST_FAILED, reading(5)],
    ['a failure with no jump waiting changes nothing', reading(5, LOADING), POST_FAILED, reading(5, LOADING)],
    ['a failure while following changes nothing', following('idle'), POST_FAILED, following('idle')],
    ['the end in view keeps the wait (a jump from the end waits there)', reading(990, LOADING_POST), SEES_END, reading(990, LOADING_POST)],
    ['a reader scroll ends the wait', reading(5, LOADING_POST), SCROLL, reading(5)],
    ['a press keeps the wait', reading(5, LOADING_POST), PRESS, reading(5, LOADING_POST)],
    ['moving up keeps the wait (a hold may move up)', reading(5, LOADING_POST), leftEnd(9, true), reading(5, LOADING_POST)],
    ['height inserted above while waiting holds the place', reading(5, LOADING_POST), LAYOUT, reading(5, LOADING_POST, HOLD)],
    ['a marker near while waiting does not read on', reading(5, LOADING_POST), approached(true), reading(5, LOADING_POST)],
    ['a gap press ends the wait (its read may replace the jump read)', reading(5, LOADING_POST), GAP_REQUESTED, reading(5, IDLE, awaitingGap)],
    ['a gap press ends Latest waiting for the tail too', reading(5, LOADING), GAP_REQUESTED, reading(5, IDLE, awaitingGap)],
    ['a gap press keeps our running jump', reading(5, STARTED), GAP_REQUESTED, reading(5, STARTED, awaitingGap)],
    ['latestShown does not end the wait', reading(5, LOADING_POST), latestShown(12), reading(5, LOADING_POST)],
    ['from the end to a post still to arrive: wait for it there, keep counting from the end', following('idle', awaitingGap), jumpPost(12, 'later', 9), reading(9, awaitArrival(12), awaitingGap)],
    ['reading, to a post still to arrive: the count stays', reading(5, STARTED), jumpPost(12, 'later'), reading(5, awaitArrival(12))],
    ['the post arrived: move to it and focus it', reading(9, awaitArrival(12, 'page')), postsShown(10, 11, 12), reading(9, moveTo(12, 'page'), focusOn(12))],
    ['other posts arrived: keep waiting', reading(9, awaitArrival(12)), postsShown(10, 11), reading(9, awaitArrival(12))],
    ['posts arriving while waiting at the end hold the place', reading(9, awaitArrival(12)), ARRIVED, reading(9, awaitArrival(12), HOLD)],
    ['the end in view keeps the wait for an arrival', reading(9, awaitArrival(12)), SEES_END, reading(9, awaitArrival(12))],
    ['issued keeps the wait for an arrival', reading(9, awaitArrival(12), HOLD), ISSUED, reading(9, awaitArrival(12))],
    ['a reader scroll ends the wait for an arrival', reading(9, awaitArrival(12)), SCROLL, reading(9)],
    ['a press ends the wait for an arrival (nothing says that it waits)', reading(9, awaitArrival(12)), PRESS, reading(9)],
    ['a gap press ends the wait for an arrival', reading(9, awaitArrival(12)), GAP_REQUESTED, reading(9, IDLE, awaitingGap)],
    ['a failed jump read is not of the arrival', reading(9, awaitArrival(12)), POST_FAILED, reading(9, awaitArrival(12))],
    ['a marker near while waiting for an arrival does not read on', reading(9, awaitArrival(12)), approached(true), reading(9, awaitArrival(12))],
    ['Latest replaces the wait for an arrival', reading(9, awaitArrival(12)), jumpLatest(9, false), reading(9, AWAITING)],
  ])('%s', (_, state, event, next) => {
    expect(transition(state, event)).toEqual(next);
  });

  it.each<[string, FollowState, FollowEvent]>([
    ['posts shown with no jump waiting', reading(5), postsShown(500)],
    ['other posts shown while waiting', reading(5, LOADING_POST), postsShown(499)],
    ['a failure with no jump waiting', reading(5, STARTED), POST_FAILED],
    ['a post outside the thread', reading(5), jumpPost(0, 'absent')],
    ['the end in view while waiting', reading(5, LOADING_POST), SEES_END],
  ])('returns the same object when nothing changes (%s)', (_, state, event) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each<[string, FollowState, readonly FollowEffect[]]>([
    ['following idle', following('idle'), []],
    ['following requested scrolls to the end', following('requested'), [{ kind: 'scrollToEnd' }]],
    ['following started', following('started'), []],
    ['following holding', following('idle', { ...HOLD, residual: 0.5 }), [{ kind: 'holdPosition', residual: 0.5 }]],
    ['reading idle', reading(5), []],
    ['reading holding', reading(5, IDLE, { ...HOLD, residual: -0.25 }), [{ kind: 'holdPosition', residual: -0.25 }]],
    ['reading requested scrolls to the post', reading(9, toPost(6)), [{ kind: 'scrollToPost', no: 6, motion: 'smooth' }]],
    ['reading awaiting the tail asks for it', reading(5, AWAITING), [{ kind: 'loadLatest' }]],
    ['reading with the tail read issued', reading(5, LOADING), []],
    ['reading started', reading(5, STARTED), []],
    ['reading waiting for an arrival asks for nothing (the stream brings it)', reading(5, awaitArrival(12)), []],
    [
      'scroll before focus',
      reading(9, toPost(6), focusOn(6)),
      [
        { kind: 'scrollToPost', no: 6, motion: 'smooth' },
        { kind: 'focusPost', no: 6 },
      ],
    ],
    ['focus alone', following('idle', focusOn(4)), [{ kind: 'focusPost', no: 4 }]],
    ['a focus wait is not an effect', following('idle', awaitingGap), []],
    ['reading on by itself', reading(5, IDLE, AUTO), [{ kind: 'readForward', to: 850 }]],
    ['a jump to a post in a gap asks for its read', reading(5, AWAIT_POST), [{ kind: 'loadPost', no: 500 }]],
    ['a jump read already issued asks for nothing', reading(5, LOADING_POST), []],
    [
      'a move to a post moves at once, then focuses it',
      reading(5, moveTo(500), focusOn(500)),
      [
        { kind: 'scrollToPost', no: 500, motion: 'instant' },
        { kind: 'focusPost', no: 500 },
      ],
    ],
    ['a move to the top of the page scrolls the page, then focuses post 1', reading(5, moveTo(1, 'page'), focusOn(1)), [{ kind: 'scrollToTop' }, { kind: 'focusPost', no: 1 }]],
  ])('%s', (_, state, effects) => {
    expect(fx(state)).toEqual(effects);
  });
});

describe('unreadCount and seenNoOf', () => {
  it.each<[FollowState, number, number, number | undefined]>([
    [following('idle'), 9, 0, undefined],
    [reading(5), 9, 4, 5],
    [reading(5), 5, 0, 5],
    [reading(9), 5, 0, 9],
  ])('%o at lastNo %i counts %i', (state, lastNo, count, seen) => {
    expect(unreadCount(state, lastNo)).toBe(count);
    expect(seenNoOf(state)).toBe(seen);
  });
});

describe('readerInputOf', () => {
  it.each<[{ type: string; key?: string }, 'scroll' | 'press']>([
    [{ type: 'wheel' }, 'scroll'],
    [{ type: 'touchstart' }, 'scroll'],
    [{ type: 'keydown', key: 'ArrowDown' }, 'scroll'],
    [{ type: 'keydown', key: 'ArrowUp' }, 'scroll'],
    [{ type: 'keydown', key: 'PageDown' }, 'scroll'],
    [{ type: 'keydown', key: 'PageUp' }, 'scroll'],
    [{ type: 'keydown', key: 'Home' }, 'scroll'],
    [{ type: 'keydown', key: 'End' }, 'scroll'],
    [{ type: 'keydown', key: ' ' }, 'scroll'],
    [{ type: 'keydown', key: 'Tab' }, 'scroll'],
    [{ type: 'keydown', key: 'a' }, 'press'],
    [{ type: 'keydown' }, 'press'],
    [{ type: 'pointerdown' }, 'press'],
  ])('%o is a %s', (event, input) => {
    expect(readerInputOf(event)).toBe(input);
  });
});
