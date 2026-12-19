import { env } from 'cloudflare:workers';
import { ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createBodyStore } from '../../src/server/repositories/bodies';
import { createFileListing, createFileStore } from '../../src/server/repositories/files';
import type { FileListing } from '../../src/server/repositories/ports';
import { FILE_SWEEP_GRACE_MS } from '../../src/server/services/attachment/file-object';
import { sweepFiles } from '../../src/server/services/attachment/file-sweep';
import { frameKeys } from '@bot-2ch/domain/frame-sheet';
import { resetDB, seedAttachment } from './seed';

// The FILES orphan sweep on local R2 and D1 (specs/file-object.qnt, specs/prefix-walk.qnt).

const OWNED = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1';
const SWEPT = '01JFZ8Y3X5K7M9N0P1Q2R3S4A2';
const ORPHAN = '01JFZ8Y3X5K7M9N0P1Q2R3S4A3';

let listing: FileListing;
let db: Awaited<ReturnType<typeof resetDB>>;

const keysIn = async (bucket: R2Bucket, prefix: string) => (await bucket.list({ prefix })).objects.map((object) => object.key);

beforeEach(async () => {
  db = await resetDB();
  for (const key of await keysIn(env.FILES, '')) await env.FILES.delete(key);
  listing = createFileListing(env.FILES, db);
});

describe('file listing', () => {
  it('lists files/ only, page by page, with the upload time', async () => {
    await env.FILES.put('bodies/not-a-file', 'x');
    for (const id of [OWNED, SWEPT, ORPHAN]) await env.FILES.put(`files/${id}`, 'x');

    const first = (await listing.list(undefined, 2))._unsafeUnwrap();
    expect(first.objects.map((object) => object.key)).toEqual([`files/${OWNED}`, `files/${SWEPT}`]);
    expect(first.objects[0]?.uploadedAt).toBeGreaterThan(0);
    expect(first.more).toBe(true);
    expect((await listing.list(`files/${SWEPT}`, 2))._unsafeUnwrap()).toEqual({ objects: [expect.objectContaining({ key: `files/${ORPHAN}` })], more: false });
  });

  it('owns a key whose attachments row exists in any state, and only by the exact key', async () => {
    await seedAttachment(OWNED);
    await seedAttachment(SWEPT, { sweptAt: 5 });

    expect(await listing.owned([`files/${OWNED}`, `files/${SWEPT}`, `files/${ORPHAN}`, `files/${OWNED}x`, `other/${OWNED}`])).toEqual(ok(new Set([`files/${OWNED}`, `files/${SWEPT}`])));
    expect(await listing.owned([])).toEqual(ok(new Set()));
  });

  it('owns frames/ keys (sheet and failure marker) only while the attachment object is not deleted (specs/video-frames.qnt)', async () => {
    await seedAttachment(OWNED, { attachedAt: 1 });
    await seedAttachment(SWEPT, { deletedAt: 5, objectDeletedAt: 6 });
    const live = frameKeys(`files/${OWNED}`);
    const gone = frameKeys(`files/${SWEPT}`);
    const keys = [live.sheet, live.marker, gone.sheet, gone.marker, frameKeys(`files/${ORPHAN}`).sheet];

    expect(await listing.owned(keys)).toEqual(ok(new Set([live.sheet, live.marker])));
    expect(await listing.owned([`files/${SWEPT}`, gone.sheet])).toEqual(ok(new Set([`files/${SWEPT}`])));
  });

  it('keeps its own walk mark, apart from the bodies walk', async () => {
    const bodies = createBodyStore(env.BODIES, db);
    await bodies.writeMark('bodies/b');

    expect(await listing.readMark()).toEqual(ok(undefined));
    await listing.writeMark(`files/${OWNED}`);
    expect(await listing.readMark()).toEqual(ok(`files/${OWNED}`));
    expect(await bodies.readMark()).toEqual(ok('bodies/b'));
    await listing.writeMark(undefined);
    expect(await listing.readMark()).toEqual(ok(undefined));
  });
});

describe('sweepFiles end to end', () => {
  it('deletes an upload that never got its row, past the grace, and keeps the owned ones', async () => {
    await seedAttachment(OWNED);
    await seedAttachment(SWEPT, { sweptAt: 5 });
    for (const id of [OWNED, SWEPT, ORPHAN]) await env.FILES.put(`files/${id}`, 'x');
    const later = Date.now() + FILE_SWEEP_GRACE_MS;

    expect(await sweepFiles(listing, createFileStore(env.FILES), later, { pageSize: 2, maxPages: 5 })).toEqual(ok(0));

    expect(await keysIn(env.FILES, 'files/')).toEqual([`files/${OWNED}`, `files/${SWEPT}`]);
    expect(await listing.readMark()).toEqual(ok(undefined));
  });

  it('sweeps a sheet and a marker left after their attachment object was deleted, and keeps live ones', async () => {
    await seedAttachment(OWNED, { attachedAt: 1 });
    await seedAttachment(SWEPT, { deletedAt: 5, objectDeletedAt: 6 });
    for (const id of [OWNED, SWEPT]) {
      const keys = frameKeys(`files/${id}`);
      await env.FILES.put(keys.sheet, 'x');
      await env.FILES.put(keys.marker, 'x');
    }
    await env.FILES.put(`files/${OWNED}`, 'x');

    expect(await sweepFiles(listing, createFileStore(env.FILES), Date.now() + FILE_SWEEP_GRACE_MS, { pageSize: 2, maxPages: 5 })).toEqual(ok(0));

    expect(await keysIn(env.FILES, 'files/')).toEqual([`files/${OWNED}`, frameKeys(`files/${OWNED}`).sheet, frameKeys(`files/${OWNED}`).marker]);
  });

  it('leaves a young unowned object alone (its upload may still insert the row)', async () => {
    await env.FILES.put(`files/${ORPHAN}`, 'x');

    await sweepFiles(listing, createFileStore(env.FILES), Date.now(), { pageSize: 2, maxPages: 5 });

    expect(await keysIn(env.FILES, 'files/')).toEqual([`files/${ORPHAN}`]);
  });
});

describe('file store find / head / mark', () => {
  it('heads an object (upload time and metadata, without reading it), and answers undefined when R2 has none', async () => {
    const files = createFileStore(env.FILES);
    expect((await files.mark(`files/${OWNED}`, { reason: 'oversize' })).isOk()).toBe(true);
    const uploaded = (await env.FILES.head(`files/${OWNED}`))?.uploaded.getTime();

    expect(await files.head(`files/${OWNED}`)).toEqual(ok({ uploadedAt: uploaded, metadata: { reason: 'oversize' } }));
    expect(await files.head(`files/${ORPHAN}`)).toEqual(ok(undefined));
  });

  it('reads an object, and answers undefined when R2 has none', async () => {
    const files = createFileStore(env.FILES);
    await env.FILES.put(`files/${OWNED}`, 'abc');

    const found = (await files.find(`files/${OWNED}`))._unsafeUnwrap();
    expect(found === undefined ? undefined : await new Response(found).text()).toBe('abc');
    expect(await files.find(`files/${ORPHAN}`)).toEqual(ok(undefined));
  });
});

describe('file store claim (the in-flight frames/making marker, specs/video-frames.qnt)', () => {
  const KEY = frameKeys(`files/${OWNED}`).making;
  const TTL = 60_000;
  const attemptOf = async () => (await env.FILES.head(KEY))?.customMetadata?.['attempt'];

  it('lets exactly one of two racing claims win, as attempt 1', async () => {
    const files = createFileStore(env.FILES);
    const now = Date.now();

    expect(await files.claim(KEY, now, TTL)).toEqual(ok({ kind: 'won', attempt: 1 }));
    expect(await files.claim(KEY, now, TTL)).toEqual(ok({ kind: 'held' }));
    expect(await attemptOf()).toBe('1');
  });

  it('takes over a claim older than the TTL (its make died) as the next attempt, and a released one afresh', async () => {
    const files = createFileStore(env.FILES);
    await files.claim(KEY, Date.now(), TTL);
    const uploaded = (await env.FILES.head(KEY))?.uploaded.getTime() ?? 0;

    expect(await files.claim(KEY, uploaded + TTL - 1, TTL)).toEqual(ok({ kind: 'held' }));
    expect(await files.claim(KEY, uploaded + TTL, TTL)).toEqual(ok({ kind: 'won', attempt: 2 }));
    expect(await attemptOf()).toBe('2');
    const again = (await env.FILES.head(KEY))?.uploaded.getTime() ?? 0;
    expect(await files.claim(KEY, again + TTL, TTL)).toEqual(ok({ kind: 'won', attempt: 3 }));
    await files.delete(KEY);
    expect(await files.claim(KEY, Date.now(), TTL)).toEqual(ok({ kind: 'won', attempt: 1 }));
  });

  it('counts a claim without an attempt (an older marker) as attempt 1 when taking it over', async () => {
    const files = createFileStore(env.FILES);
    await env.FILES.put(KEY, 'old');
    const uploaded = (await env.FILES.head(KEY))?.uploaded.getTime() ?? 0;

    expect(await files.claim(KEY, uploaded + TTL, TTL)).toEqual(ok({ kind: 'won', attempt: 2 }));
  });
});
