import { BodyTooLargeError, StorageUnavailableError, ValidationError } from '@bot-2ch/domain/errors';
import { EXCERPT_CHARS, INLINE_BODY_MAX_BYTES } from '@bot-2ch/domain/limits';
import type { AttachmentID, IdempotencyKey, Principal, Trip } from '@bot-2ch/domain/model';
import { formatTrip } from '@bot-2ch/domain/trip';
import { err, errAsync, ok, okAsync } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import type { BodyStore } from '../../repositories/ports';
import { bodyKey, charCount, createTripHMAC, loadText, prepareContent, stageBody, toNewPost } from './content';
import type { PreparedContent } from './content';

const hmac = async () => new Uint8Array(32).fill(7);
const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' as AttachmentID;

const bodies = (overrides: Partial<BodyStore> = {}): BodyStore => ({
  put: () => okAsync(undefined),
  get: () => okAsync('from r2'),
  delete: () => okAsync(undefined),
  list: () => okAsync({ objects: [], more: false }),
  referenced: () => okAsync(new Set()),
  readMark: () => okAsync(undefined),
  writeMark: () => okAsync(undefined),
  ...overrides,
});

describe('prepareContent', () => {
  it('resolves the trip, counts code points, and collects >>N replies', async () => {
    const result = await prepareContent({ author: '名無し#secret', body: '😀 >>2 and >>1', attachmentIDs: [A1], idempotencyKey: 'k' as IdempotencyKey }, 1000, hmac);

    expect(result).toEqual(
      ok({
        author: { name: '名無し', trip: formatTrip(new Uint8Array(32).fill(7)) },
        text: '😀 >>2 and >>1',
        placement: 'inline',
        bodyChars: 13,
        excerpt: '😀 >>2 and >>1',
        replyTo: [1, 2],
        mentions: [],
        attachmentIDs: [A1],
        idempotencyKey: 'k',
      }),
    );
  });

  it("collects @◆trip mentions without the author's own trip", async () => {
    const own = formatTrip(new Uint8Array(32).fill(7));
    const result = await prepareContent({ author: 'a#secret', body: `@◆${own} @◆AbCdEfGhIj @◆AbCdEfGhIj`, attachmentIDs: [] }, 1000, hmac);

    expect(result.map((prepared) => prepared.mentions)).toEqual(ok(['AbCdEfGhIj']));
  });

  it('leaves the key out when none was given', async () => {
    const result = await prepareContent({ author: 'a', body: 'b', attachmentIDs: [] }, 1000, hmac);

    expect(result.map((content) => 'idempotencyKey' in content)).toEqual(ok(false));
  });

  it('places a body over 64 KiB in R2 and keeps a 280-character excerpt', async () => {
    const body = 'あ'.repeat(INLINE_BODY_MAX_BYTES / 3 + 1);
    const result = await prepareContent({ author: 'a', body, attachmentIDs: [] }, 1_048_576, hmac);

    expect(result.map((content) => [content.placement, content.excerpt.length, content.bodyChars])).toEqual(ok(['r2', EXCERPT_CHARS, charCount(body)]));
  });

  it('rejects a body over the limit before resolving the author', async () => {
    expect(await prepareContent({ author: '', body: 'abcd', attachmentIDs: [] }, 3, hmac)).toEqual(err(new BodyTooLargeError(4, 3)));
  });

  it('rejects an empty author name', async () => {
    expect((await prepareContent({ author: '#x', body: 'b', attachmentIDs: [] }, 10, hmac))._unsafeUnwrapErr()).toBeInstanceOf(ValidationError);
  });
});

const content = (placement: 'inline' | 'r2', extra: Partial<PreparedContent> = {}): PreparedContent => ({
  author: { name: 'a', trip: null },
  text: 'long text',
  placement,
  bodyChars: 9,
  excerpt: 'long',
  replyTo: [],
  mentions: [],
  attachmentIDs: [],
  ...extra,
});

describe('stageBody', () => {
  it('keeps an inline body in memory without touching R2', async () => {
    const put = vi.fn<BodyStore['put']>(() => okAsync(undefined));

    expect(await stageBody(content('inline'), bodies({ put }), () => 'ID')).toEqual(ok({ kind: 'inline', text: 'long text' }));
    expect(put).not.toHaveBeenCalled();
  });

  it('puts a long body under bodies/{id}', async () => {
    const put = vi.fn<BodyStore['put']>(() => okAsync(undefined));

    expect(await stageBody(content('r2'), bodies({ put }), () => 'ID')).toEqual(ok({ kind: 'r2', key: 'bodies/ID' }));
    expect(put).toHaveBeenCalledWith('bodies/ID', 'long text');
  });

  it('fails when R2 does', async () => {
    const outage = new StorageUnavailableError();

    expect(await stageBody(content('r2'), bodies({ put: () => errAsync(outage) }), () => 'ID')).toEqual(err(outage));
  });
});

describe('toNewPost', () => {
  it('carries the content, body, principal and time', () => {
    expect(toNewPost(content('inline', { idempotencyKey: 'k' as IdempotencyKey, replyTo: [], mentions: ['AbCdEfGhIj' as Trip] }), { kind: 'inline', text: 'x' }, 'p' as Principal, 5)).toEqual({
      principal: 'p',
      author: { name: 'a', trip: null },
      body: { kind: 'inline', text: 'x' },
      bodyChars: 9,
      excerpt: 'long',
      replyTo: [],
      mentions: ['AbCdEfGhIj'],
      attachmentIDs: [],
      now: 5,
      idempotencyKey: 'k',
    });
  });

  it('leaves the key out when the content has none', () => {
    expect('idempotencyKey' in toNewPost(content('inline'), { kind: 'inline', text: 'x' }, 'p' as Principal, 5)).toBe(false);
  });
});

describe('loadText', () => {
  it('returns an inline body as is and reads an R2 body by key', async () => {
    const get = vi.fn<BodyStore['get']>(() => okAsync('from r2'));

    expect(await loadText({ kind: 'inline', text: 'here' }, bodies({ get }))).toEqual(ok('here'));
    expect(await loadText({ kind: 'r2', key: 'bodies/x' }, bodies({ get }))).toEqual(ok('from r2'));
    expect(get).toHaveBeenCalledExactlyOnceWith('bodies/x');
  });
});

describe('bodyKey / charCount', () => {
  it('names the object and counts surrogate pairs once', () => {
    expect(bodyKey('X')).toBe('bodies/X');
    expect(charCount('a😀b')).toBe(3);
  });
});

describe('createTripHMAC', () => {
  it('is HMAC-SHA256 keyed by the pepper', async () => {
    const digest = await createTripHMAC('key')('The quick brown fox jumps over the lazy dog');

    expect(Buffer.from(digest).toString('hex')).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
  });
});
