import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { COMPLETE_LEASE_MS, UPLOAD_SESSION_TTL_MS, finishDeadlinePassed, fx, issued, rejectionError, settledAnswer, transition } from './attachment-upload';
import type { UploadEvent, UploadRejection, UploadSession } from './attachment-upload';
import { AttachmentDeniedError, AttachmentExpiredError, AttachmentTooLargeError, UploadInProgressError } from './errors';
import type { AttachmentID } from './model';

const ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4U1' as AttachmentID;
const T = 1_000_000;
const EXP = T + 900_000;
const LEASE = COMPLETE_LEASE_MS;

const tooLarge: UploadRejection = { kind: 'tooLarge', bytes: 9, limitBytes: 8 };
const denied: UploadRejection = { kind: 'denied', reason: 'denylisted-content' };

const iss: UploadSession = { kind: 'issued', expiresAt: EXP };
const comp: UploadSession = { kind: 'completing', since: T, expiresAt: EXP };
const ver: UploadSession = { kind: 'verified' };
const rejReq: UploadSession = { kind: 'rejected', rejection: denied, cleanup: 'requested' };
const rejDone: UploadSession = { kind: 'rejected', rejection: denied, cleanup: 'done' };
const expReq: UploadSession = { kind: 'expired', cleanup: 'requested' };
const expDone: UploadSession = { kind: 'expired', cleanup: 'done' };

const eventOf = (kind: UploadEvent['kind']): UploadEvent => {
  switch (kind) {
    case 'claim':
      return { kind, now: EXP + LEASE * 10 };
    case 'sweep':
      return { kind, now: EXP + LEASE * 10 };
    case 'rejected':
      return { kind, rejection: tooLarge };
    case 'released':
    case 'accepted':
    case 'cleaned':
      return { kind };
  }
};

describe('constants', () => {
  it('a session lives 15 minutes; a claim 2', () => {
    expect([UPLOAD_SESSION_TTL_MS, COMPLETE_LEASE_MS]).toEqual([15 * 60 * 1000, 2 * 60 * 1000]);
  });

  it('issued() starts the clock', () => {
    expect(issued(T)).toEqual({ kind: 'issued', expiresAt: T + UPLOAD_SESSION_TTL_MS });
    expect(issued(T, 5)).toEqual({ kind: 'issued', expiresAt: T + 5 });
  });
});

describe('transition (specs/attachment-upload.qnt)', () => {
  it.each<{ name: string; state: UploadSession; event: UploadEvent; expected: UploadSession }>([
    // issued
    { name: 'issued + claim before expiry → completing', state: iss, event: { kind: 'claim', now: EXP - 1 }, expected: { kind: 'completing', since: EXP - 1, expiresAt: EXP } },
    { name: 'issued + claim at expiry → same', state: iss, event: { kind: 'claim', now: EXP }, expected: iss },
    { name: 'issued + released → same', state: iss, event: { kind: 'released' }, expected: iss },
    { name: 'issued + accepted → same', state: iss, event: { kind: 'accepted' }, expected: iss },
    { name: 'issued + rejected → same', state: iss, event: { kind: 'rejected', rejection: denied }, expected: iss },
    { name: 'issued + sweep before expiry → same', state: iss, event: { kind: 'sweep', now: EXP - 1 }, expected: iss },
    { name: 'issued + sweep at expiry → expired', state: iss, event: { kind: 'sweep', now: EXP }, expected: expReq },
    { name: 'issued + cleaned → same', state: iss, event: { kind: 'cleaned' }, expected: iss },
    // completing
    { name: 'completing + claim within the lease → same', state: comp, event: { kind: 'claim', now: T + LEASE - 1 }, expected: comp },
    { name: 'completing + claim once the lease ran out → claimed again', state: comp, event: { kind: 'claim', now: T + LEASE }, expected: { kind: 'completing', since: T + LEASE, expiresAt: EXP } },
    {
      name: 'completing + claim, lease out, just before expiry → claimed again',
      state: { ...comp, since: EXP - 1 - LEASE },
      event: { kind: 'claim', now: EXP - 1 },
      expected: { kind: 'completing', since: EXP - 1, expiresAt: EXP },
    },
    { name: 'completing + claim, lease out, at expiry → same', state: { ...comp, since: EXP - LEASE }, event: { kind: 'claim', now: EXP }, expected: { ...comp, since: EXP - LEASE } },
    { name: 'completing + claim, lease out, past expiry → same', state: comp, event: { kind: 'claim', now: EXP + LEASE }, expected: comp },
    { name: 'completing + released → issued', state: comp, event: { kind: 'released' }, expected: iss },
    { name: 'completing + accepted → verified', state: comp, event: { kind: 'accepted' }, expected: ver },
    { name: 'completing + rejected → rejected', state: comp, event: { kind: 'rejected', rejection: tooLarge }, expected: { kind: 'rejected', rejection: tooLarge, cleanup: 'requested' } },
    { name: 'completing + sweep before expiry → same', state: comp, event: { kind: 'sweep', now: EXP - 1 }, expected: comp },
    { name: 'completing + sweep at expiry within the lease → same', state: { ...comp, since: EXP - 1 }, event: { kind: 'sweep', now: EXP }, expected: { ...comp, since: EXP - 1 } },
    { name: 'completing + sweep at expiry, lease out → expired', state: { ...comp, since: EXP - LEASE }, event: { kind: 'sweep', now: EXP }, expected: expReq },
    { name: 'completing + cleaned → same', state: comp, event: { kind: 'cleaned' }, expected: comp },
    // verified
    ...(['claim', 'released', 'accepted', 'rejected', 'sweep', 'cleaned'] as const).map((kind) => ({ name: `verified + ${kind} → same`, state: ver, event: eventOf(kind), expected: ver })),
    // rejected / expired
    ...(['claim', 'released', 'accepted', 'rejected', 'sweep'] as const).flatMap((kind) =>
      [rejReq, rejDone, expReq, expDone].map((state) => ({ name: `${state.kind}{${state.cleanup}} + ${kind} → same`, state, event: eventOf(kind), expected: state })),
    ),
    { name: 'rejected{requested} + cleaned → done', state: rejReq, event: { kind: 'cleaned' }, expected: rejDone },
    { name: 'rejected{done} + cleaned → same', state: rejDone, event: { kind: 'cleaned' }, expected: rejDone },
    { name: 'expired{requested} + cleaned → done', state: expReq, event: { kind: 'cleaned' }, expected: expDone },
    { name: 'expired{done} + cleaned → same', state: expDone, event: { kind: 'cleaned' }, expected: expDone },
  ])('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toEqual(expected);
  });

  it('returns the same reference when an event is ignored', () => {
    expect(transition(ver, { kind: 'cleaned' })).toBe(ver);
    expect(transition(rejDone, { kind: 'cleaned' })).toBe(rejDone);
  });
});

describe('fx', () => {
  it.each<{ state: UploadSession; expected: ReturnType<typeof fx> }>([
    { state: iss, expected: [] },
    { state: comp, expected: [{ kind: 'finish' }] },
    { state: ver, expected: [] },
    { state: rejReq, expected: [{ kind: 'abortMultipart' }, { kind: 'deleteObject' }] },
    { state: rejDone, expected: [] },
    { state: expReq, expected: [{ kind: 'abortMultipart' }, { kind: 'deleteObject' }] },
    { state: expDone, expected: [] },
  ])('$state.kind', ({ state, expected }) => {
    expect(fx(state)).toEqual(expected);
  });
});

describe('finishDeadlinePassed', () => {
  it.each([
    { now: T, expected: false },
    { now: T + LEASE - 1, expected: false },
    { now: T + LEASE, expected: true },
  ])('$now', ({ now, expected }) => {
    expect(finishDeadlinePassed(T, now)).toBe(expected);
  });
});

describe('settledAnswer (a call that could not claim)', () => {
  it.each<{ state: UploadSession; expected: ReturnType<typeof settledAnswer> }>([
    { state: iss, expected: err(new AttachmentExpiredError(ID)) },
    { state: comp, expected: err(new UploadInProgressError(ID)) },
    { state: ver, expected: ok('verified') },
    { state: rejReq, expected: err(new AttachmentDeniedError('denylisted-content')) },
    { state: { kind: 'rejected', rejection: tooLarge, cleanup: 'done' }, expected: err(new AttachmentTooLargeError(9, 8)) },
    { state: expReq, expected: err(new AttachmentExpiredError(ID)) },
    { state: expDone, expected: err(new AttachmentExpiredError(ID)) },
  ])('$state.kind', ({ state, expected }) => {
    expect(settledAnswer(state, ID)).toEqual(expected);
  });

  it('rejectionError names the reason', () => {
    expect(rejectionError({ kind: 'denied', reason: 'size-mismatch' })).toEqual(new AttachmentDeniedError('size-mismatch'));
  });
});
