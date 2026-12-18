import { env } from 'cloudflare:workers';
import { AttachmentNotFoundError } from '@bot-2ch/domain/errors';
import { ATTACHMENT_TTL_MS } from '@bot-2ch/domain/limits';
import type { AttachmentID, PostNo } from '@bot-2ch/domain/model';
import { err, ok } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createAttachmentRepository } from '../../src/server/repositories/attachments';
import { createBodyStore } from '../../src/server/repositories/bodies';
import type { AttachmentRepository, BodyStore } from '../../src/server/repositories/ports';
import { createPostRepository } from '../../src/server/repositories/posts';
import { ALICE, NOW, resetDB, seedAttachment, seedBoard, seedThread, THREAD } from './seed';

const A1 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A1' as AttachmentID;
const A2 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A2' as AttachmentID;
const A3 = '01JFZ8Y3X5K7M9N0P1Q2R3S4A3' as AttachmentID;

let attachments: AttachmentRepository;
let bodies: BodyStore;
let db: Awaited<ReturnType<typeof resetDB>>;

beforeEach(async () => {
  db = await resetDB();
  attachments = createAttachmentRepository(db);
  bodies = createBodyStore(env.BODIES, db);
});

const kinds = async (ids: readonly AttachmentID[]) => (await attachments.lookup(ids)).map((records) => records.map((record) => [record.id, record.lifecycle.kind]));

describe('attachment repository', () => {
  it('inserts an image and reads it back as a pending upload', async () => {
    const image = {
      id: A1,
      kind: 'image' as const,
      filename: 'cat.png',
      mime: 'image/png',
      bytes: 10,
      sha256: 'abc',
      createdAt: NOW,
      width: 4,
      height: 3,
      alt: 'a cat',
      state: { kind: 'pending' as const, expiresAt: NOW + ATTACHMENT_TTL_MS },
    };

    expect(await attachments.insert({ attachment: image, r2Key: 'files/x', uploadedBy: ALICE })).toEqual(ok(undefined));
    expect(await attachments.require(A1)).toEqual(ok({ id: A1, r2Key: 'files/x', lifecycle: { kind: 'pending', expiresAt: NOW + ATTACHMENT_TTL_MS, uploadedBy: ALICE }, attachment: image }));
  });

  it('reads the lifecycle from the marks', async () => {
    await seedAttachment(A1, { attachedAt: 5 });
    await seedAttachment(A2, { sweptAt: 5, objectDeletedAt: 6 });
    await seedAttachment(A3, { attachedAt: 5, deletedAt: 7 });

    expect((await attachments.require(A1)).map((record) => [record.lifecycle, record.attachment?.state])).toEqual(
      ok([
        { kind: 'attached', attachedAt: 5 },
        { kind: 'attached', attachedAt: 5 },
      ]),
    );
    expect((await attachments.require(A2)).map((record) => [record.lifecycle, record.attachment])).toEqual(ok([{ kind: 'swept', object: 'done' }, undefined]));
    expect((await attachments.require(A3)).map((record) => record.lifecycle)).toEqual(ok({ kind: 'deleted', deletedAt: 7, object: 'requested' }));
  });

  it('reports a missing id and looks up only the ids that exist', async () => {
    await seedAttachment(A1);

    expect(await attachments.require(A2)).toEqual(err(new AttachmentNotFoundError(A2)));
    expect(await kinds([A1, A2])).toEqual(ok([[A1, 'pending']]));
  });

  it('sweeps only a pending row, and marks its object once', async () => {
    await seedAttachment(A1);
    await seedAttachment(A2, { attachedAt: 3 });

    expect(await attachments.save(A1, { kind: 'swept', object: 'requested' }, NOW)).toEqual(ok(true));
    expect(await attachments.save(A1, { kind: 'swept', object: 'requested' }, NOW)).toEqual(ok(false));
    expect(await attachments.save(A2, { kind: 'swept', object: 'requested' }, NOW)).toEqual(ok(false));
    expect(await attachments.save(A1, { kind: 'swept', object: 'done' }, NOW + 1)).toEqual(ok(true));
    expect(await attachments.save(A1, { kind: 'swept', object: 'done' }, NOW + 2)).toEqual(ok(false));
    expect((await attachments.require(A1)).map((record) => record.lifecycle)).toEqual(ok({ kind: 'swept', object: 'done' }));
  });

  it('deletes a live row once, and marks its object once', async () => {
    await seedAttachment(A1, { attachedAt: 3 });
    await seedAttachment(A2, { sweptAt: 3 });

    expect(await attachments.save(A1, { kind: 'deleted', deletedAt: 9, object: 'requested' }, NOW)).toEqual(ok(true));
    expect(await attachments.save(A1, { kind: 'deleted', deletedAt: 9, object: 'requested' }, NOW)).toEqual(ok(false));
    expect(await attachments.save(A2, { kind: 'deleted', deletedAt: 9, object: 'requested' }, NOW)).toEqual(ok(false));
    expect(await attachments.save(A2, { kind: 'deleted', deletedAt: 9, object: 'done' }, NOW)).toEqual(ok(false));
    expect(await attachments.save(A1, { kind: 'deleted', deletedAt: 9, object: 'done' }, NOW)).toEqual(ok(true));
    expect((await attachments.require(A1)).map((record) => record.lifecycle)).toEqual(ok({ kind: 'deleted', deletedAt: 9, object: 'done' }));
  });

  it('never saves a live state', async () => {
    await seedAttachment(A1);

    expect(await attachments.save(A1, { kind: 'attached', attachedAt: 1 }, NOW)).toEqual(ok(false));
    expect(await attachments.save(A1, { kind: 'pending', expiresAt: 1, uploadedBy: ALICE }, NOW)).toEqual(ok(false));
  });

  it('lists expired pending uploads and rows whose object is still requested', async () => {
    await seedAttachment(A1, { createdAt: NOW - ATTACHMENT_TTL_MS });
    await seedAttachment(A2, { createdAt: NOW - ATTACHMENT_TTL_MS + 1 });
    await seedAttachment(A3, { createdAt: 0, deletedAt: 4 });
    await seedAttachment('01JFZ8Y3X5K7M9N0P1Q2R3S4A4', { createdAt: 0, sweptAt: 4, objectDeletedAt: 5 });

    expect((await attachments.listExpired(NOW, 10)).map((records) => records.map((record) => record.id))).toEqual(ok([A1]));
    expect((await attachments.listObjectRequested(10)).map((records) => records.map((record) => record.id))).toEqual(ok([A3]));
  });

  it('finds the attachments of a post and of a thread in order', async () => {
    await seedBoard();
    await seedThread(THREAD);
    for (const id of [A1, A2, A3]) await seedAttachment(id);
    const posts = createPostRepository(db);
    const post = { principal: ALICE, author: { name: 'a', trip: null }, body: { kind: 'inline' as const, text: 'x' }, bodyChars: 1, excerpt: 'x', replyTo: [], mentions: [], now: NOW };
    await posts.append(THREAD, { ...post, attachmentIDs: [A2, A1] });
    await posts.append(THREAD, { ...post, attachmentIDs: [A3] });

    expect((await attachments.ofPost(THREAD, 1 as PostNo)).map((records) => records.map((record) => record.id))).toEqual(ok([A2, A1]));
    expect((await attachments.ofThread(THREAD)).map((records) => records.map((record) => record.id))).toEqual(ok([A2, A1, A3]));
  });
});

describe('body store', () => {
  it('puts, reads and deletes a body', async () => {
    expect(await bodies.put('bodies/a', 'ながい本文')).toEqual(ok(undefined));
    expect(await bodies.get('bodies/a')).toEqual(ok('ながい本文'));
    expect(await bodies.delete('bodies/a')).toEqual(ok(undefined));
    expect((await bodies.get('bodies/a')).isErr()).toBe(true);
  });

  it('lists bodies/ page by page with their upload time', async () => {
    await env.BODIES.put('other/x', 'no');
    for (const key of ['bodies/a', 'bodies/b', 'bodies/c']) await bodies.put(key, key);

    const first = (await bodies.list(undefined, 2))._unsafeUnwrap();
    expect(first.objects.map((object) => object.key)).toEqual(['bodies/a', 'bodies/b']);
    expect(first.objects[0]?.uploadedAt).toBeGreaterThan(0);
    expect(first.more).toBe(true);
    const second = (await bodies.list('bodies/b', 2))._unsafeUnwrap();
    expect(second).toEqual({ objects: [expect.objectContaining({ key: 'bodies/c' })], more: false });
  });

  it('keeps the walk mark in D1: read, overwrite and clear', async () => {
    expect(await bodies.readMark()).toEqual(ok(undefined));
    await bodies.writeMark('bodies/b');
    await bodies.writeMark('bodies/c');
    expect(await bodies.readMark()).toEqual(ok('bodies/c'));
    await bodies.writeMark(undefined);
    expect(await bodies.readMark()).toEqual(ok(undefined));
  });

  it('tells which keys a post references', async () => {
    await seedBoard();
    await seedThread(THREAD);
    const posts = createPostRepository(db);
    await posts.append(THREAD, {
      principal: ALICE,
      author: { name: 'a', trip: null },
      body: { kind: 'r2', key: 'bodies/used' },
      bodyChars: 1,
      excerpt: 'x',
      replyTo: [],
      mentions: [],
      attachmentIDs: [],
      now: NOW,
    });

    expect(await bodies.referenced(['bodies/used', 'bodies/orphan'])).toEqual(ok(new Set(['bodies/used'])));
    expect(await bodies.referenced([])).toEqual(ok(new Set()));
  });
});
