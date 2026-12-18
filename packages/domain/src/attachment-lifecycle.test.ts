import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { checkAttachable, fromAttachmentState, fx, transition, uploaded } from './attachment-lifecycle';
import type { AttachmentEffect, AttachmentEvent, AttachmentLifecycle, ObjectMark } from './attachment-lifecycle';
import { AttachmentDeniedError, AttachmentExpiredError, AttachmentNotFoundError, ValidationError } from './errors';
import { ATTACHMENT_TTL_MS, MAX_ATTACHMENTS_PER_POST } from './limits';
import type { AttachmentID, AttachmentState, Principal } from './model';

const t0 = 1_700_000_000_000;
const expiresAt = t0 + 1000;
const owner = 'bot@example.test' as Principal;
const stranger = 'other@example.test' as Principal;
const id = (n: number): AttachmentID => `01J00000000000000000000AT${n}` as AttachmentID;

const pending: AttachmentLifecycle = { kind: 'pending', expiresAt, uploadedBy: owner };
const attached: AttachmentLifecycle = { kind: 'attached', attachedAt: t0 + 10 };
const swept = (object: ObjectMark = 'requested'): AttachmentLifecycle => ({ kind: 'swept', object });
const deleted = (object: ObjectMark = 'requested', deletedAt = t0 + 20): AttachmentLifecycle => ({ kind: 'deleted', deletedAt, object });

const objectDeleted: AttachmentEvent = { kind: 'objectDeleted' };

describe('transition', () => {
  it.each<{ name: string; state: AttachmentLifecycle; event: AttachmentEvent; expected: AttachmentLifecycle }>([
    { name: 'pending + attach before expiry', state: pending, event: { kind: 'attach', now: expiresAt - 1 }, expected: { kind: 'attached', attachedAt: expiresAt - 1 } },
    { name: 'pending + sweep at expiry', state: pending, event: { kind: 'sweep', now: expiresAt }, expected: swept() },
    { name: 'pending + sweep after expiry', state: pending, event: { kind: 'sweep', now: expiresAt + 1 }, expected: swept() },
    { name: 'pending + delete', state: pending, event: { kind: 'delete', at: t0 + 5 }, expected: deleted('requested', t0 + 5) },
    { name: 'attached + delete', state: attached, event: { kind: 'delete', at: t0 + 5 }, expected: deleted('requested', t0 + 5) },
    { name: 'swept (requested) + objectDeleted', state: swept(), event: objectDeleted, expected: swept('done') },
    { name: 'deleted (requested) + objectDeleted', state: deleted(), event: objectDeleted, expected: deleted('done') },
  ])('$name', ({ state, event, expected }) => {
    expect(transition(state, event)).toStrictEqual(expected);
  });

  it.each<{ name: string; state: AttachmentLifecycle; event: AttachmentEvent }>([
    { name: 'pending + attach at expiry', state: pending, event: { kind: 'attach', now: expiresAt } },
    { name: 'pending + sweep before expiry', state: pending, event: { kind: 'sweep', now: expiresAt - 1 } },
    { name: 'pending + objectDeleted', state: pending, event: objectDeleted },
    { name: 'attached + attach', state: attached, event: { kind: 'attach', now: t0 } },
    { name: 'attached + sweep (an attached upload is never swept)', state: attached, event: { kind: 'sweep', now: expiresAt + 1 } },
    { name: 'attached + objectDeleted', state: attached, event: objectDeleted },
    { name: 'swept + attach', state: swept(), event: { kind: 'attach', now: t0 } },
    { name: 'swept + sweep', state: swept(), event: { kind: 'sweep', now: expiresAt } },
    { name: 'swept + delete', state: swept(), event: { kind: 'delete', at: t0 } },
    { name: 'swept (done) + objectDeleted', state: swept('done'), event: objectDeleted },
    { name: 'deleted + attach', state: deleted(), event: { kind: 'attach', now: t0 } },
    { name: 'deleted + sweep', state: deleted(), event: { kind: 'sweep', now: expiresAt } },
    { name: 'deleted + delete keeps the first deletedAt', state: deleted(), event: { kind: 'delete', at: t0 + 99 } },
    { name: 'deleted (done) + objectDeleted', state: deleted('done'), event: objectDeleted },
  ])('$name returns the same state', ({ state, event }) => {
    expect(transition(state, event)).toBe(state);
  });
});

describe('fx', () => {
  it.each<{ name: string; state: AttachmentLifecycle; expected: readonly AttachmentEffect[] }>([
    { name: 'pending', state: pending, expected: [] },
    { name: 'attached', state: attached, expected: [] },
    { name: 'swept, object requested', state: swept(), expected: [{ kind: 'deleteObject' }] },
    { name: 'swept, object done', state: swept('done'), expected: [] },
    { name: 'deleted, object requested', state: deleted(), expected: [{ kind: 'deleteObject' }] },
    { name: 'deleted, object done', state: deleted('done'), expected: [] },
  ])('$name', ({ state, expected }) => {
    expect(fx(state)).toStrictEqual(expected);
  });
});

describe('uploaded', () => {
  it('expires after the default TTL (24h)', () => {
    expect(uploaded(t0, owner)).toStrictEqual({ kind: 'pending', expiresAt: t0 + 24 * 60 * 60 * 1000, uploadedBy: owner });
    expect(ATTACHMENT_TTL_MS).toBe(86_400_000);
  });

  it('takes a TTL', () => {
    expect(uploaded(t0, owner, 5)).toStrictEqual({ kind: 'pending', expiresAt: t0 + 5, uploadedBy: owner });
  });
});

describe('fromAttachmentState', () => {
  it.each<{ state: AttachmentState; expected: AttachmentLifecycle }>([
    { state: { kind: 'pending', expiresAt }, expected: pending },
    { state: { kind: 'attached', attachedAt: t0 + 10 }, expected: attached },
  ])('$state.kind', ({ state, expected }) => {
    expect(fromAttachmentState(state, owner)).toStrictEqual(expected);
  });
});

describe('checkAttachable', () => {
  const states = new Map<AttachmentID, AttachmentLifecycle>([
    [id(1), pending],
    [id(2), pending],
    [id(3), pending],
    [id(4), pending],
    [id(5), pending],
    [id(6), attached],
    [id(7), swept()],
    [id(8), deleted()],
    [id(9), { kind: 'pending', expiresAt: t0, uploadedBy: owner }],
  ]);
  const lookup = (attachmentID: AttachmentID): AttachmentLifecycle | undefined => states.get(attachmentID);
  const now = t0 + 1;

  it.each<{ name: string; ids: readonly AttachmentID[]; expected: ReturnType<typeof checkAttachable> }>([
    { name: 'no attachments', ids: [], expected: ok([]) },
    { name: 'one pending', ids: [id(1)], expected: ok([id(1)]) },
    { name: 'exactly four', ids: [id(1), id(2), id(3), id(4)], expected: ok([id(1), id(2), id(3), id(4)]) },
    {
      name: 'five is too many',
      ids: [id(1), id(2), id(3), id(4), id(5)],
      expected: err(new ValidationError([{ path: 'attachment_ids', message: `at most ${MAX_ATTACHMENTS_PER_POST} attachments` }])),
    },
    { name: 'a repeated id', ids: [id(1), id(1)], expected: err(new ValidationError([{ path: 'attachment_ids', message: 'duplicate attachment id' }])) },
    { name: 'an unknown id', ids: [id(1), id(42)], expected: err(new AttachmentNotFoundError(id(42))) },
    { name: 'a swept upload is gone', ids: [id(7)], expected: err(new AttachmentNotFoundError(id(7))) },
    { name: 'a deleted upload is gone', ids: [id(8)], expected: err(new AttachmentNotFoundError(id(8))) },
    { name: 'an upload already attached elsewhere', ids: [id(6)], expected: err(new AttachmentDeniedError('already-attached')) },
    { name: 'an expired upload', ids: [id(9)], expected: err(new AttachmentExpiredError(id(9))) },
  ])('$name', ({ ids, expected }) => {
    expect(checkAttachable(ids, lookup, now, owner)).toStrictEqual(expected);
  });

  it('hides an upload of another principal as not found', () => {
    expect(checkAttachable([id(1)], lookup, now, stranger)).toStrictEqual(err(new AttachmentNotFoundError(id(1))));
  });

  it('hides an expired upload of another principal as not found', () => {
    expect(checkAttachable([id(9)], lookup, now, stranger)).toStrictEqual(err(new AttachmentNotFoundError(id(9))));
  });

  it('accepts an upload until just before its expiry', () => {
    expect(checkAttachable([id(9)], lookup, t0 - 1, owner)).toStrictEqual(ok([id(9)]));
  });

  it('rejects an upload at its expiry', () => {
    expect(checkAttachable([id(9)], lookup, t0, owner)).toStrictEqual(err(new AttachmentExpiredError(id(9))));
  });

  it('treats an unknown stored state as not found', () => {
    const bogus = { kind: 'bogus' } as unknown as AttachmentLifecycle;
    expect(checkAttachable([id(1)], () => bogus, t0, owner)).toStrictEqual(err(new AttachmentNotFoundError(id(1))));
  });

  it('reports the first failing id', () => {
    expect(checkAttachable([id(1), id(9), id(42)], lookup, now, owner)._unsafeUnwrapErr()).toMatchObject({ attachmentID: id(9) });
  });
});
