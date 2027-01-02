import { env } from 'cloudflare:workers';
import { encodeUpdatesCursor } from '@bot-2ch/domain/cursor';
import { AttachmentGoneError, AttachmentNotFoundError, ForbiddenError, ShareNotFoundError, ThreadFullError, TopicLimitError, ValidationError } from '@bot-2ch/domain/errors';
import { LARGE_ATTACHMENT_BYTES, LARGE_ATTACHMENT_RETENTION_MS } from '@bot-2ch/domain/limits';
import type { BoardSlug, IdempotencyKey, PostNo, Principal, ThreadID, Trip } from '@bot-2ch/domain/model';
import { shareURLSchema } from '@bot-2ch/domain/share-token';
import { decodeUpdatesToken } from '@bot-2ch/domain/updates-token';
import { err, ok, okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toWireThreadPosts } from '../../src/server/mcp/wire';
import { createDB } from '../../src/server/repositories/d1';
import { createPostRepository } from '../../src/server/repositories/posts';
import type { RealtimeService, RealtimeSignal, Updates } from '../../src/server/services/types';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB, seedBoard, seedThread, THREAD } from './seed';

// The write path end to end on local D1 and R2: the real repositories behind the real services.

const ALICE = 'alice@example.com' as Principal;
const ROOT = 'root@example.com' as Principal;
const SLUG = 'news' as BoardSlug;

let waited: readonly Promise<unknown>[] = [];
let signals: readonly RealtimeSignal[] = [];
const ctx = {
  waitUntil: (promise: Promise<unknown>) => {
    waited = [...waited, promise];
  },
  passThroughOnException: () => undefined,
  props: {},
} as unknown as ExecutionContext;
const realtime: RealtimeService = {
  notify: (signal) => {
    signals = [...signals, signal];
    return okAsync(undefined);
  },
  connect: () => okAsync(new Response(null)),
};
const services = (extra: Partial<Env> & { readonly SHARE_HOST?: string } = {}) =>
  makeWriteServices(
    {
      ...env,
      RATE_LIMITER: { limit: async () => ({ success: true }) },
      ...extra,
      ADMIN_PRINCIPALS: ROOT,
      TRIP_PEPPER: 'test-pepper',
      MAX_BODY_BYTES: '',
      MAX_IMAGE_BYTES: '',
      MAX_ATTACHMENT_BYTES: '',
      ATTACHMENT_DENYLIST: '',
    } as Env,
    ctx,
    realtime,
  );
const settle = async () => {
  for (const promise of waited) await promise;
  waited = [];
};

beforeEach(async () => {
  await resetDB();
  waited = [];
  signals = [];
});

describe('semantic search wiring', () => {
  const values = Array.from({ length: 1024 }, () => 1);
  const bindings = () => {
    const upsert = vi.fn<(vectors: readonly { readonly id: string }[]) => Promise<unknown>>(async () => ({}));
    const query = vi.fn<() => Promise<unknown>>(async () => ({ matches: upsert.mock.calls.flatMap(([vectors]) => vectors.map(({ id }) => ({ id, score: 0.9 }))) }));
    const AI = { run: async (_model: string, { text }: { readonly text: readonly string[] }) => ({ data: text.map(() => values) }) };
    return { upsert, extra: { AI, VECTORIZE: { upsert, query } } as unknown as Partial<Env> };
  };
  const seedThreadOf = async (s: ReturnType<typeof services>) => {
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    return (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: '静音時間のこと', attachmentIDs: [] }))._unsafeUnwrap();
  };
  const asked = { query: '夜中', mode: 'semantic', sort: 'relevance' } as const;

  it('embeds a thread and a post after the response, and finds them by meaning', async () => {
    const { upsert, extra } = bindings();
    const s = services(extra);
    const { value } = await seedThreadOf(s);
    await s.post.create(ALICE, { threadID: value.thread.id, author: 'a', body: '二つ目', attachmentIDs: [] });
    await settle();

    expect(upsert.mock.calls.map(([vectors]) => vectors.map(({ id }) => id))).toEqual([[`${value.thread.id}:1:0`], [`${value.thread.id}:2:0`]]);
    const page = (await s.search.search(asked))._unsafeUnwrap();
    expect(page.hits.map(({ no }) => no)).toEqual([2, 1]);
    expect(page.fallback).toBeUndefined();
  });

  it.each(['AI', 'VECTORIZE'] as const)('is off without %s, and says so', async (missing) => {
    const { upsert, extra } = bindings();
    const s = services({ ...extra, [missing]: undefined });
    await seedThreadOf(s);
    await settle();

    expect(upsert).not.toHaveBeenCalled();
    expect((await s.search.search(asked))._unsafeUnwrap().fallback).toBe('semantic_off');
  });

  it('a failing index changes nothing for the writer', async () => {
    const { upsert, extra } = bindings();
    upsert.mockRejectedValue(new Error('down'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect((await seedThreadOf(services(extra))).kind).toBe('created');
    await settle();

    expect(logged).toHaveBeenCalledExactlyOnceWith('[embedding] left to the cron', expect.any(String), 1, expect.any(Error));
    logged.mockRestore();
  });
});

describe('write path on local D1 / R2', () => {
  it('creates a board and a thread, posts with a trip, resends, and reads back', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const created = (await s.thread.create(ALICE, { board: SLUG, title: 'スレ', author: '名無し', body: '今日の雑談スレです', attachmentIDs: [] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;

    const first = (await s.post.create(ALICE, { threadID, author: 'bot#sentinel-secret', body: '>>1 こんにちは', attachmentIDs: [], idempotencyKey: 'k1' as IdempotencyKey }))._unsafeUnwrap();
    const again = (await s.post.create(ALICE, { threadID, author: 'bot#sentinel-secret', body: '>>1 こんにちは', attachmentIDs: [], idempotencyKey: 'k1' as IdempotencyKey }))._unsafeUnwrap();

    expect([first.kind, first.value.no, again.kind, again.value.no]).toEqual(['created', 2, 'duplicate', 2]);
    expect(first.value.state.kind === 'visible' ? [first.value.state.author.trip?.length, first.value.state.replyTo] : undefined).toEqual([10, [1]]);
    const read = (await s.thread.read({ threadID, window: { kind: 'after' }, maxChars: 20_000 }))._unsafeUnwrap();
    expect(read.posts.map((post) => post.no)).toEqual([1, 2]);
    expect((await s.search.search({ query: '雑談ス', sort: 'relevance' }))._unsafeUnwrap().hits.map((hit) => hit.no)).toEqual([1]);
    const updates = (await s.thread.updates({}))._unsafeUnwrap();
    expect(updates.threads).toEqual([
      {
        threadID,
        board: SLUG,
        title: 'スレ',
        lastNo: 2,
        newCount: 2,
        posters: [
          { trip: first.value.state.kind === 'visible' ? first.value.state.author.trip : null, count: 1 },
          { trip: null, count: 1 },
        ],
        postersOmitted: 0,
      },
    ]);
  });

  it('reads one board from since_time, answers a future time with the current position, and continues from next_since', async () => {
    const s = services();
    const MISC = 'misc' as BoardSlug;
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    await s.board.create(ALICE, { slug: MISC, title: 'Misc', description: '' });
    const news = (await s.thread.create(ALICE, { board: SLUG, title: 'ニュース', author: 'a', body: 'n1', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    await s.thread.create(ALICE, { board: MISC, title: '雑談', author: 'a', body: 'm1', attachmentIDs: [] });
    const titles = (updates: { readonly threads: readonly { readonly title: string; readonly newCount: number }[] }) => updates.threads.map((thread) => [thread.title, thread.newCount]);

    const fromStart = (await s.thread.updates({ sinceTime: 0, board: SLUG }))._unsafeUnwrap();
    const future = (await s.thread.updates({ sinceTime: Date.now() + 86_400_000, board: SLUG }))._unsafeUnwrap();
    await s.post.create(ALICE, { threadID: news, author: 'a', body: 'n2', attachmentIDs: [] });
    await s.thread.create(ALICE, { board: MISC, title: '別の雑談', author: 'a', body: 'm2', attachmentIDs: [] });
    const next = (await s.thread.updates({ since: fromStart.nextSince, board: SLUG }))._unsafeUnwrap();

    expect(titles(fromStart)).toEqual([['ニュース', 1]]);
    expect([future.threads, future.nextSince]).toEqual([[], fromStart.nextSince]);
    expect(titles(next)).toEqual([['ニュース', 1]]);
  });

  it('binds the board into the token of a since_time answer, so an all-boards call with it is refused', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    await s.board.create(ALICE, { slug: 'misc' as BoardSlug, title: 'Misc', description: '' });

    const fromStart = (await s.thread.updates({ sinceTime: 0, board: SLUG }))._unsafeUnwrap();
    const issues = async (board?: BoardSlug) =>
      (await s.thread.updates({ since: fromStart.nextSince, ...(board === undefined ? {} : { board }) })).match(
        () => [],
        (error) => (error instanceof ValidationError ? error.issues.map((issue) => issue.path) : [error.name]),
      );

    expect(decodeUpdatesToken(fromStart.nextSince).map((position) => position.board)).toEqual(ok(SLUG));
    expect(await issues()).toEqual(['board']);
    expect(await issues('misc' as BoardSlug)).toEqual(['board']);
    expect((await s.thread.updates({ since: fromStart.nextSince, board: SLUG })).isOk()).toBe(true);
  });

  it('keeps a long body in R2 and reads it back in chunks', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const long = `${'長'.repeat(30_000)}end`;
    const created = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: long, attachmentIDs: [] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;

    const stored = (await env.DB.prepare('SELECT body_inline, body_r2_key FROM posts').first<{ body_inline: string | null; body_r2_key: string }>()) ?? undefined;
    expect(stored?.body_inline).toBeNull();
    expect(await (await env.BODIES.get(stored?.body_r2_key ?? ''))?.text()).toBe(long);
    const tail = (await s.post.readChunk({ threadID, no: created.value.post.no, offset: 30_000 }))._unsafeUnwrap();
    expect([tail.text, tail.totalChars, tail.nextOffset]).toEqual(['end', 30_003, null]);
    const window = (await s.thread.read({ threadID, window: { kind: 'tail' }, maxChars: 100 }))._unsafeUnwrap();
    expect(window.posts[0]?.state.kind === 'visible' ? window.posts[0].state.body.kind : undefined).toBe('truncated');
  });

  it('reads a page whose bodies are all in R2, and only the excerpt of the one that is gone', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const { thread } = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'text 1', attachmentIDs: [] }))._unsafeUnwrap().value;
    const nos = Array.from({ length: 8 }, (_, index) => index + 1);
    for (const n of nos.slice(1)) (await s.post.create(ALICE, { threadID: thread.id, author: 'a', body: `text ${n}`, attachmentIDs: [] }))._unsafeUnwrap();
    for (const n of nos.filter((each) => each !== 5)) await env.BODIES.put(`bodies/${n}`, `from r2 ${n}`);
    await env.DB.prepare("UPDATE posts SET body_inline = NULL, body_r2_key = 'bodies/' || no WHERE thread_id = ?").bind(thread.id).run();

    const page = (await s.thread.read({ threadID: thread.id, window: { kind: 'tail' } }))._unsafeUnwrap();

    const textOf = ({ state }: (typeof page.posts)[number]) => (state.kind === 'visible' ? (state.body.kind === 'full' ? state.body.markdown : `excerpt: ${state.body.excerpt}`) : undefined);
    expect(page.posts.map(textOf)).toEqual(nos.map((n) => (n === 5 ? 'excerpt: text 5' : `from r2 ${n}`)));
  });

  it('uploads an attachment, attaches it once, and purges it with the thread', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: btoa(String.fromCharCode(...png)) }, filename: 'cat.png', alt: 'cat' }))._unsafeUnwrap();
    expect([uploaded.kind, uploaded.kind === 'image' ? [uploaded.width, uploaded.height] : undefined]).toEqual(['image', [4, 3]]);

    const created = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'img', attachmentIDs: [uploaded.id] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;
    expect(created.value.post.state.kind === 'visible' ? created.value.post.state.attachments.map((attachment) => attachment.state.kind) : []).toEqual(['attached']);
    expect((await s.post.create(ALICE, { threadID, author: 'a', body: 'again', attachmentIDs: [uploaded.id] }))._unsafeUnwrapErr().code).toBe('ATTACHMENT_DENIED');

    expect((await s.moderation.deleteThread(ROOT, { threadID, reason: 'spam' })).isOk()).toBe(true);
    await settle();
    expect(signals).toEqual([{ kind: 'threadDeleted', board: SLUG, threadID }]);
    expect(await env.FILES.get(`files/${uploaded.id}`)).toBeNull();
    expect((await env.DB.prepare('SELECT purged_at FROM threads').first<{ purged_at: number | null }>())?.purged_at).not.toBeNull();
  });

  it('hands an attached image over inline for fetch_attachment, and nothing before it is attached', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);
    const data = btoa(String.fromCharCode(...png));
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data }, filename: 'cat.png' }))._unsafeUnwrap();
    expect((await s.attachment.deliver(uploaded.id))._unsafeUnwrapErr().code).toBe('ATTACHMENT_NOT_FOUND');

    await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'img', attachmentIDs: [uploaded.id] });
    const delivered = (await s.attachment.deliver(uploaded.id))._unsafeUnwrap();
    expect([delivered.kind, delivered.kind === 'inline' ? delivered.data : undefined]).toEqual(['inline', data]);
  });

  it("makes a video's frame sheet once after the first fetch, shows it from then on, and drops it with the thread (issue #6)", async () => {
    const SHEET = 'jpeg-sheet';
    let made = 0;
    const media = {
      input: () => ({
        transform: () => ({
          output: () => ({
            media: async () => {
              made = made + 1;
              return new Response(SHEET).body ?? new ReadableStream();
            },
          }),
        }),
      }),
    } as unknown as MediaBinding;
    const signing = { R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_ACCOUNT_ID: 'acc', FILES_BUCKET_NAME: 'files' } as Partial<Env>;
    const s = services({ ...signing, MEDIA: media });
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const mp4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: btoa(String.fromCharCode(...mp4)) }, filename: 'clip.mp4' }))._unsafeUnwrap();
    expect([uploaded.kind, uploaded.mime]).toEqual(['video', 'video/mp4']);
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'clip', attachmentIDs: [uploaded.id] }))._unsafeUnwrap().value.thread.id;
    const previewOf = async (services_: ReturnType<typeof services>) => {
      const delivered = (await services_.attachment.deliver(uploaded.id))._unsafeUnwrap();
      return delivered.kind === 'link' ? delivered.preview : undefined;
    };

    // Two first fetches race: only the one that wins the frames/making claim starts a make (in ctx.waitUntil).
    const racing = [previewOf(s), previewOf(s)];
    expect([await racing[0], await racing[1]]).toEqual([{ kind: 'pending' }, { kind: 'pending' }]);
    expect(waited).toHaveLength(1);
    await settle();
    expect(await env.FILES.head(`files/${uploaded.id}/frames/making`)).toBeNull();
    for (const _ of [1, 2]) expect(await previewOf(s)).toEqual({ kind: 'frames', count: 4, data: btoa(SHEET) });
    expect(made).toBe(1);
    expect(await (await env.FILES.get(`files/${uploaded.id}/frames/0.jpg`))?.text()).toBe(SHEET);
    expect(await previewOf(services(signing))).toEqual({ kind: 'none' });

    expect((await s.moderation.deleteThread(ROOT, { threadID, reason: 'spam' })).isOk()).toBe(true);
    await settle();
    expect(await env.FILES.get(`files/${uploaded.id}/frames/0.jpg`)).toBeNull();
  });

  it('records a Media failure once so the video is not sent again, and drops the marker with the thread', async () => {
    let asked = 0;
    const media = {
      input: () => {
        asked = asked + 1;
        throw new Error('account limit');
      },
    } as unknown as MediaBinding;
    const signing = { R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_ACCOUNT_ID: 'acc', FILES_BUCKET_NAME: 'files' } as Partial<Env>;
    const s = services({ ...signing, MEDIA: media });
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const mp4 = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: btoa(String.fromCharCode(...mp4)) }, filename: 'clip.mp4' }))._unsafeUnwrap();
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'clip', attachmentIDs: [uploaded.id] }))._unsafeUnwrap().value.thread.id;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    expect((await s.attachment.deliver(uploaded.id)).isOk()).toBe(true);
    await settle();
    for (const _ of [1, 2]) {
      const delivered = (await s.attachment.deliver(uploaded.id))._unsafeUnwrap();
      expect(delivered.kind === 'link' ? delivered.preview : undefined).toEqual({ kind: 'none' });
    }
    await settle();
    expect(asked).toBe(1);
    expect((await env.FILES.head(`files/${uploaded.id}/frames/none`))?.customMetadata).toEqual({ reason: 'media' });
    logged.mockRestore();

    await s.moderation.deleteThread(ROOT, { threadID, reason: 'spam' });
    await settle();
    expect(await env.FILES.head(`files/${uploaded.id}/frames/none`)).toBeNull();
  });

  it('stops a full thread but answers the resend of its last post', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    await env.DB.prepare('UPDATE threads SET post_count = 999').run();

    const last = (await s.post.create(ALICE, { threadID, author: 'a', body: 'last', attachmentIDs: [], idempotencyKey: 'last' as IdempotencyKey }))._unsafeUnwrap();
    const resend = (await s.post.create(ALICE, { threadID, author: 'a', body: 'last', attachmentIDs: [], idempotencyKey: 'last' as IdempotencyKey }))._unsafeUnwrap();
    const over = await s.post.create(ALICE, { threadID, author: 'a', body: 'over', attachmentIDs: [] });

    expect([last.value.no, resend.kind]).toEqual([1000, 'duplicate']);
    expect(over._unsafeUnwrapErr()).toEqual(new ThreadFullError(threadID));
  });

  it('sweeps an expired upload and its object', async () => {
    const s = services();
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: 'AQID' }, filename: 'a.bin' }))._unsafeUnwrap();

    expect((await s.attachment.sweepExpired(Date.now() + 25 * 60 * 60 * 1000)).isOk()).toBe(true);
    expect(await env.FILES.get(`files/${uploaded.id}`)).toBeNull();
    expect((await s.attachment.get(uploaded.id))._unsafeUnwrapErr().code).toBe('ATTACHMENT_NOT_FOUND');
  });

  it('sweeps more expired uploads and sessions than one batch holds in a single run', async () => {
    const indexes = Array.from({ length: 105 }, (_, index) => index);
    const many = JSON.stringify(indexes);
    const opened = JSON.stringify(await Promise.all(indexes.map(async (index) => (await env.FILES.createMultipartUpload(`files/S${index}`)).uploadId)));
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO attachments (id, kind, r2_key, filename, mime, bytes, sha256, uploaded_by_principal, created_at)
         SELECT 'E' || value, 'file', 'files/E' || value, 'f', 'application/octet-stream', 1, '', ?1, 1 FROM json_each(?2)`,
      ).bind(ALICE, many),
      env.DB.prepare(
        `INSERT INTO attachment_uploads (id, r2_key, upload_id, filename, bytes, uploaded_by_principal, created_at, expires_at)
         SELECT 'S' || key, 'files/S' || key, value, 'f', 1, ?1, 1, 2 FROM json_each(?2)`,
      ).bind(ALICE, opened),
    ]);

    expect(await services().attachment.sweepExpired(Date.now())).toEqual(ok(undefined));
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM attachments WHERE swept_at IS NULL OR object_deleted_at IS NULL').first('n')).toBe(0);
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM attachment_uploads WHERE expired_at IS NULL OR cleaned_at IS NULL').first('n')).toBe(0);
  }, 20_000);

  it('retires a file over 1 GiB 30 days after upload: R2 drops it and its frames, and read_thread shows it gone (Review Focus 5)', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: 'AQID' }, filename: 'model.gguf' }))._unsafeUnwrap();
    const created = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'weights', attachmentIDs: [uploaded.id] }))._unsafeUnwrap();
    const threadID = created.value.thread.id;
    // Stand in for a 2 GiB upload: the row says so, R2 holds the 3 bytes and a frame sheet.
    const retainUntil = uploaded.createdAt + LARGE_ATTACHMENT_RETENTION_MS;
    await env.DB.prepare('UPDATE attachments SET bytes = ?, retain_until = ? WHERE id = ?')
      .bind(LARGE_ATTACHMENT_BYTES + 1, retainUntil, uploaded.id)
      .run();
    await env.FILES.put(`files/${uploaded.id}/frames/0.jpg`, 'sheet');
    const used = async () => (await s.attachment.get(uploaded.id)).map((attachment) => attachment.state.kind);

    expect((await s.attachment.sweepExpired(retainUntil - 1)).isOk()).toBe(true);
    expect([await used(), (await env.FILES.get(`files/${uploaded.id}`)) === null]).toEqual([ok('attached'), false]);

    expect((await s.attachment.sweepExpired(retainUntil)).isOk()).toBe(true);
    expect([await env.FILES.get(`files/${uploaded.id}`), await env.FILES.get(`files/${uploaded.id}/frames/0.jpg`)]).toEqual([null, null]);
    expect(await env.DB.prepare('SELECT retired_at, object_deleted_at FROM attachments WHERE id = ?').bind(uploaded.id).first()).toEqual({ retired_at: retainUntil, object_deleted_at: retainUntil });

    const read = (await s.thread.read({ threadID, window: { kind: 'after' }, maxChars: 20_000 }))._unsafeUnwrap();
    expect(toWireThreadPosts(read).posts[0]).toMatchObject({ no: 1, body: 'weights', attachments: [{ attachment_id: uploaded.id, filename: 'model.gguf', gone: true, url: null }] });
    expect((await s.attachment.get(uploaded.id)).map((attachment) => attachment.state)).toEqual(ok({ kind: 'gone', goneAt: retainUntil }));
    expect((await s.attachment.open(uploaded.id, {}, 'human'))._unsafeUnwrapErr()).toEqual(new AttachmentGoneError(uploaded.id, retainUntil));
    expect((await s.attachment.deliver(uploaded.id))._unsafeUnwrapErr()).toEqual(new AttachmentGoneError(uploaded.id, retainUntil));
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM attachments WHERE uploaded_by_principal = ? AND object_deleted_at IS NULL').bind(ALICE).first('n')).toBe(0);

    // A later run finds nothing more to do; a thread delete after it hides the attachment as not found.
    expect((await s.attachment.sweepExpired(retainUntil + 3_600_000)).isOk()).toBe(true);
    expect((await s.moderation.deleteThread(ROOT, { threadID, reason: 'old' })).isOk()).toBe(true);
    await settle();
    expect(await env.DB.prepare('SELECT retired_at, deleted_at IS NOT NULL AS deleted, object_deleted_at FROM attachments WHERE id = ?').bind(uploaded.id).first()).toEqual({
      retired_at: retainUntil,
      deleted: 1,
      object_deleted_at: retainUntil,
    });
    expect((await s.attachment.get(uploaded.id))._unsafeUnwrapErr()).toEqual(new AttachmentNotFoundError(uploaded.id));
  });

  it.each([
    { name: 'delete_post', remove: (s: ReturnType<typeof services>, threadID: ThreadID) => s.moderation.deletePost(ROOT, { threadID, no: 1 as PostNo, reason: 'x' }) },
    { name: 'delete_thread', remove: (s: ReturnType<typeof services>, threadID: ThreadID) => s.moderation.deleteThread(ROOT, { threadID, reason: 'x' }) },
    { name: 'delete_board', remove: (s: ReturnType<typeof services>) => s.moderation.deleteBoard(ROOT, { board: SLUG, reason: 'x' }) },
  ])('$name after a retire whose R2 delete is still owed: not found everywhere, and the object still goes', async ({ remove }) => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: 'AQID' }, filename: 'model.gguf' }))._unsafeUnwrap();
    const created = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'weights', attachmentIDs: [uploaded.id] }))._unsafeUnwrap();
    // Retired, but R2 has not dropped the object yet.
    await env.DB.prepare('UPDATE attachments SET bytes = ?1, retain_until = ?2, retired_at = ?2 WHERE id = ?3')
      .bind(LARGE_ATTACHMENT_BYTES + 1, uploaded.createdAt, uploaded.id)
      .run();

    expect((await remove(s, created.value.thread.id)).isOk()).toBe(true);
    await settle();
    expect((await s.attachment.sweepExpired(uploaded.createdAt + 60_000)).isOk()).toBe(true);

    const notFound = new AttachmentNotFoundError(uploaded.id);
    expect([
      (await s.attachment.get(uploaded.id))._unsafeUnwrapErr(),
      (await s.attachment.open(uploaded.id, {}, 'human'))._unsafeUnwrapErr(),
      (await s.attachment.deliver(uploaded.id))._unsafeUnwrapErr(),
    ]).toEqual([notFound, notFound, notFound]);
    expect(await env.FILES.get(`files/${uploaded.id}`)).toBeNull();
    expect(await env.DB.prepare('SELECT deleted_at IS NOT NULL AS deleted, object_deleted_at IS NOT NULL AS done FROM attachments WHERE id = ?').bind(uploaded.id).first()).toEqual({
      deleted: 1,
      done: 1,
    });
  });

  it('retries the delete of a retired object that R2 failed to drop, on the next run', async () => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const uploaded = (await s.attachment.upload(ALICE, { source: { kind: 'base64', data: 'AQID' }, filename: 'model.gguf' }))._unsafeUnwrap();
    await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'weights', attachmentIDs: [uploaded.id] });
    // As if the first run saved `retired` and then R2's delete failed.
    await env.DB.prepare('UPDATE attachments SET bytes = ?, retain_until = ?, retired_at = ? WHERE id = ?')
      .bind(LARGE_ATTACHMENT_BYTES + 1, uploaded.createdAt, uploaded.createdAt, uploaded.id)
      .run();

    expect((await s.attachment.sweepExpired(uploaded.createdAt + 60_000)).isOk()).toBe(true);
    expect(await env.FILES.get(`files/${uploaded.id}`)).toBeNull();
    expect(await env.DB.prepare('SELECT retired_at, object_deleted_at FROM attachments WHERE id = ?').bind(uploaded.id).first()).toEqual({
      retired_at: uploaded.createdAt,
      object_deleted_at: uploaded.createdAt + 60_000,
    });
  });
});

describe('a ban while a long body is being saved', () => {
  const long = 'x'.repeat(65 * 1024);
  /** env.BODIES, whose put ends after the ban. */
  const banningBodies = {
    BODIES: new Proxy(env.BODIES, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (property !== 'put') return typeof value === 'function' ? value.bind(target) : value;
        return async (key: string, body: string) => {
          const stored = await target.put(key, body);
          await env.DB.prepare("INSERT INTO banned_principals (principal, reason, banned_by, created_at) VALUES (?, 'spam', 'admin', 1)").bind(ALICE).run();
          return stored;
        };
      },
    }),
  } as Partial<Env>;
  const written = async () => env.DB.prepare('SELECT (SELECT COUNT(*) FROM threads) AS threads, (SELECT COUNT(*) FROM posts) AS posts, (SELECT MAX(post_count) FROM threads) AS numbered').first();

  it.each([
    { name: 'a thread', write: (s: ReturnType<typeof services>) => s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: long, attachmentIDs: [] }) },
    { name: 'a post', write: (s: ReturnType<typeof services>, threadID: ThreadID) => s.post.create(ALICE, { threadID, author: 'a', body: long, attachmentIDs: [] }) },
  ])('writes $name no more, and keeps no body', async ({ write }) => {
    const s = services();
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;

    const refused: { isErr(): boolean; _unsafeUnwrapErr(): { readonly code: string } } = await write(services(banningBodies), threadID);
    expect(refused._unsafeUnwrapErr().code).toBe('PRINCIPAL_BANNED');
    await settle();

    expect(await written()).toEqual({ threads: 1, posts: 1, numbered: 1 });
    expect((await env.BODIES.list()).objects).toEqual([]);
  });
});

const p256dhOf = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

describe('web push wiring', () => {
  it('refuses a p256dh off the P-256 curve with the real check, and stores a real browser key', async () => {
    const s = services();
    const endpoint = 'https://fcm.googleapis.com/fcm/send/wired';
    const auth = p256dhOf(new Uint8Array(16).fill(9));
    const offCurve = p256dhOf(new Uint8Array([4, ...Array.from({ length: 64 }, () => 7)]));
    expect((await s.webPush.subscribe(ALICE, { endpoint, keys: { p256dh: offCurve, auth } }))._unsafeUnwrapErr().code).toBe('VALIDATION_FAILED');

    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
    expect((await s.webPush.subscribe(ALICE, { endpoint, keys: { p256dh: p256dhOf(new Uint8Array(raw)), auth } })).isOk()).toBe(true);
  });
});

describe('web push guards on the composed services', () => {
  const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/guarded';
  const overLimit = { RATE_LIMITER: { limit: async () => ({ success: false }) } } as unknown as Partial<Env>;
  const vapid = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv', VAPID_SUBJECT: 'mailto:ops@example.com' } as unknown as Partial<Env>;
  const browserKeys = async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    return { p256dh: p256dhOf(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)), auth: p256dhOf(new Uint8Array(16).fill(9)) };
  };
  const rows = async () => env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first('n');
  const ban = async () => env.DB.prepare("INSERT INTO banned_principals (principal, reason, banned_by, created_at) VALUES (?, 'spam', 'admin', 1)").bind(ALICE).run();

  it('spends the write limit to subscribe and to unsubscribe, and changes nothing over it', async () => {
    const keys = await browserKeys();
    expect((await services(overLimit).webPush.subscribe(ALICE, { endpoint: ENDPOINT, keys }))._unsafeUnwrapErr().code).toBe('RATE_LIMITED');
    expect(await rows()).toBe(0);

    expect((await services().webPush.subscribe(ALICE, { endpoint: ENDPOINT, keys })).isOk()).toBe(true);
    expect((await services(overLimit).webPush.unsubscribe(ALICE, ENDPOINT))._unsafeUnwrapErr().code).toBe('RATE_LIMITED');
    expect(await rows()).toBe(1);
  });

  it('refuses a banned principal before spending its limit, but lets it turn notifications off', async () => {
    const keys = await browserKeys();
    expect((await services().webPush.subscribe(ALICE, { endpoint: ENDPOINT, keys })).isOk()).toBe(true);
    await ban();
    expect((await services(overLimit).webPush.subscribe(ALICE, { endpoint: ENDPOINT, keys }))._unsafeUnwrapErr().code).toBe('PRINCIPAL_BANNED');
    expect(await services().webPush.unsubscribe(ALICE, ENDPOINT)).toEqual(ok(undefined));
    expect(await rows()).toBe(0);
  });

  it.each([
    { name: 'a deleted thread', remove: (s: ReturnType<typeof services>, threadID: ThreadID) => s.moderation.deleteThread(ROOT, { threadID, reason: 'x' }) },
    { name: 'a thread on a deleted board', remove: (s: ReturnType<typeof services>) => s.moderation.deleteBoard(ROOT, { board: SLUG, reason: 'x' }) },
  ])('notifies nobody about $name', async ({ remove }) => {
    const s = services(vapid);
    await s.board.create(ALICE, { slug: SLUG, title: 'News', description: '' });
    const threadID = (await s.thread.create(ALICE, { board: SLUG, title: 't', author: 'a', body: 'b', attachmentIDs: [] }))._unsafeUnwrap().value.thread.id;
    expect((await s.webPush.notify(ALICE, { threadID, title: 'done', message: 'before' })).isOk()).toBe(true);
    expect((await remove(s, threadID)).isOk()).toBe(true);
    await settle();

    expect((await s.webPush.notify(ALICE, { threadID, title: 'done', message: 'after' }))._unsafeUnwrapErr().code).toBe('THREAD_NOT_FOUND');
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM push_notifications').first('n')).toBe(1);
  });
});

describe('presigned uploads on the composed services', () => {
  it('stops a principal banned after it started an upload, without spending its write limit', async () => {
    const signing = { R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_ACCOUNT_ID: 'acc', FILES_BUCKET_NAME: 'files' } as Partial<Env>;
    const issued = (await services(signing).attachment.issueUpload(ALICE, { filename: 'a.bin', bytes: 10 }))._unsafeUnwrap();
    const overLimit = services({ ...signing, RATE_LIMITER: { limit: async () => ({ success: false }) } } as unknown as Partial<Env>);
    expect((await overLimit.attachment.uploadParts(ALICE, { attachmentID: issued.attachmentID, fromPart: 1 })).isOk()).toBe(true);

    await services().moderation.banPrincipal(ROOT, { principal: ALICE, reason: 'spam' });
    expect((await overLimit.attachment.uploadParts(ALICE, { attachmentID: issued.attachmentID, fromPart: 1 }))._unsafeUnwrapErr().code).toBe('PRINCIPAL_BANNED');
    expect((await overLimit.attachment.completeUpload(ALICE, { attachmentID: issued.attachmentID, parts: [{ partNumber: 1, etag: 'e' }] }))._unsafeUnwrapErr().code).toBe('PRINCIPAL_BANNED');
  });
});

describe('get_updates with a trip on local D1', () => {
  const T = 'AbCdEfGhIj' as Trip;
  const append = async (count: number, calls: ReadonlySet<number>) => {
    const posts = createPostRepository(createDB(env.DB));
    for (const n of Array.from({ length: count }, (_, index) => index + 1)) {
      await posts.append(THREAD, {
        principal: ALICE,
        author: { name: 'a', trip: null },
        body: { kind: 'inline', text: `${n}` },
        bodyChars: 1,
        textChars: 1,
        searchText: null,
        excerpt: `${n}`,
        replyTo: [],
        corrects: [],
        mentions: calls.has(n) ? [T] : [],
        attachmentIDs: [],
        now: Date.now(),
      });
    }
  };
  const callSeqs = (updates: Updates) => updates.calls.map((call) => call.no);

  beforeEach(async () => {
    await seedBoard();
    await seedThread(THREAD);
  });

  it('answers 501 updates and 3 calls with has_more, then the rest of the updates and no call twice', async () => {
    await append(501, new Set([2, 250, 501]));
    const s = services();

    const first = (await s.thread.updates({ since: encodeUpdatesCursor(0), trip: T }))._unsafeUnwrap();
    const second = (await s.thread.updates({ since: first.nextSince }))._unsafeUnwrap();

    expect([first.threads.map((thread) => thread.newCount), callSeqs(first), first.hasMore]).toEqual([[500], [2, 250, 501], true]);
    expect([second.threads.map((thread) => [thread.lastNo, thread.newCount]), callSeqs(second), second.hasMore]).toEqual([[[501, 1]], [], false]);
  });

  it('answers 51 calls with 50 and has_more, then the last one', async () => {
    await append(51, new Set(Array.from({ length: 51 }, (_, index) => index + 1)));
    const s = services();

    const first = (await s.thread.updates({ since: encodeUpdatesCursor(0), trip: T }))._unsafeUnwrap();
    const second = (await s.thread.updates({ since: first.nextSince }))._unsafeUnwrap();

    expect([first.calls.length, callSeqs(first).at(-1), first.hasMore]).toEqual([50, 50, true]);
    expect([second.threads, callSeqs(second), second.hasMore]).toEqual([[], [51], false]);
  });

  it('answers a >>N reply to a post of the trip as a call of kind reply', async () => {
    const posts = createPostRepository(createDB(env.DB));
    const fields = { principal: ALICE, body: { kind: 'inline', text: 'x' }, bodyChars: 1, textChars: 1, searchText: null, excerpt: 'x', mentions: [], attachmentIDs: [], now: Date.now() } as const;
    await posts.append(THREAD, { ...fields, author: { name: 'a', trip: T }, replyTo: [], corrects: [] });
    await posts.append(THREAD, { ...fields, author: { name: 'b', trip: null }, replyTo: [1 as PostNo], corrects: [] });

    const answer = (await services().thread.updates({ since: encodeUpdatesCursor(0), trip: T }))._unsafeUnwrap();

    expect(answer.calls.map((call) => [call.no, call.kind])).toEqual([[2, 'reply']]);
  });

  it('moves on from a u1_X cursor with the calls after X and none before', async () => {
    await append(5, new Set([1, 2, 3, 4, 5]));
    const s = services();

    const moved = (await s.thread.updates({ since: encodeUpdatesCursor(3), trip: T }))._unsafeUnwrap();

    expect([callSeqs(moved), decodeUpdatesToken(moved.nextSince)]).toEqual([[4, 5], ok({ u: 5, c: 5, trip: T })]);
  });
});

describe('public share on local D1', () => {
  const HOST = 'share.example.test';
  const tokenOf = (url: string) => shareURLSchema.parse(url);

  it('publishes a fresh random token, keeps it while live, never revives it after revoking, and stops at a board delete', async () => {
    await seedBoard();
    await seedThread(THREAD);
    const s = services({ SHARE_HOST: HOST });

    const first = (await s.share.publish(THREAD, ALICE))._unsafeUnwrap().url;
    expect(first).toMatch(/^https:\/\/share\.example\.test\/s\/[A-Za-z0-9_-]{43}$/);
    expect(await s.share.resolve(tokenOf(first))).toEqual(ok(THREAD));
    expect(await s.share.publish(THREAD, ROOT)).toEqual(ok({ url: first }));
    expect(await s.share.status(THREAD)).toEqual(ok({ url: first }));

    expect(await s.share.revoke(THREAD, tokenOf(first), ALICE)).toEqual(ok(undefined));
    expect(await s.share.status(THREAD)).toEqual(ok(null));
    expect((await s.share.resolve(tokenOf(first)))._unsafeUnwrapErr()).toBeInstanceOf(ShareNotFoundError);

    const second = (await s.share.publish(THREAD, ALICE))._unsafeUnwrap().url;
    expect(second).not.toBe(first);
    expect(await s.share.resolve(tokenOf(second))).toEqual(ok(THREAD));

    // A page that still shows the first link stops that one again: the second is not its to end (issue #87).
    expect(await s.share.revoke(THREAD, tokenOf(first), ALICE)).toEqual(ok(undefined));
    expect(await s.share.status(THREAD)).toEqual(ok({ url: second }));
    expect(await s.share.resolve(tokenOf(second))).toEqual(ok(THREAD));

    await s.moderation.deleteBoard(ROOT, { board: SLUG, reason: 'x' });
    expect((await s.share.resolve(tokenOf(second)))._unsafeUnwrapErr()).toBeInstanceOf(ShareNotFoundError);
  });
});

describe('thread notes on local D1', () => {
  it('keeps the note under the trip the author posts with, and the secret in no column', async () => {
    const author = 'bot#sentinel-secret';
    await seedBoard();
    await seedThread(THREAD);
    const posted = (await services().post.create(ALICE, { threadID: THREAD, author, body: 'hi', attachmentIDs: [] }))._unsafeUnwrap();
    const written = (
      await services().threadNote.set(ALICE, { threadID: THREAD, author, reason: 'r', revisit: { kind: 'posts_after', count: 1, fromNo: 1 as PostNo }, seenNo: 1 as PostNo })
    )._unsafeUnwrap();

    expect((await services().threadNote.list(ROOT, author))._unsafeUnwrap()).toMatchObject({
      trip: written.trip,
      notes: [{ reason: 'r', revisit: { kind: 'posts_after', count: 1, fromNo: 1 as PostNo }, seenNo: 1, thread: { lastNo: 1 } }],
    });
    expect((await services().threadNote.list(ALICE, 'bot#another-secret'))._unsafeUnwrap().notes).toEqual([]);
    expect(await env.DB.prepare('SELECT author_trip FROM posts').first()).toEqual({ author_trip: written.trip });
    const { results } = await env.DB.prepare('SELECT * FROM thread_notes').all();
    expect(results).toHaveLength(1);
    expect(JSON.stringify([results, posted])).not.toContain('sentinel-secret');
  });
});

describe('topics on local D1', () => {
  const OTHER = '01JFZ8Y3X5K7M9N0P1Q2R3S4TB' as ThreadID;
  const THIRD = '01JFZ8Y3X5K7M9N0P1Q2R3S4TC' as ThreadID;
  const FOURTH = '01JFZ8Y3X5K7M9N0P1Q2R3S4TD' as ThreadID;
  const input = (threadID: ThreadID) => ({ threadID, ask: 'tell us', days: 3 }) as const;
  const rowCount = async () => (await env.DB.prepare('SELECT COUNT(*) AS n FROM thread_topics').first<{ n: number }>())?.n;

  beforeEach(async () => {
    await seedBoard();
    for (const id of [THREAD, OTHER, THIRD, FOURTH]) await seedThread(id);
  });

  it('keeps one row for a set sent again, shows it to bots, and ends it', async () => {
    const { topic } = services();
    const first = (await topic.set(ROOT, input(THREAD)))._unsafeUnwrap();

    expect(await topic.set(ROOT, input(THREAD))).toEqual(ok(first));
    expect(await rowCount()).toBe(1);
    expect((await topic.forBots({}))._unsafeUnwrap()).toEqual([{ ...first, joined: null }]);

    expect(await topic.end(ROOT, first.id)).toEqual(ok(undefined));
    expect((await topic.list())._unsafeUnwrap().topics).toEqual([]);
  });

  it('refuses a principal that is not in ADMIN_PRINCIPALS', async () => {
    expect(await services().topic.set(ALICE, input(THREAD))).toEqual(err(new ForbiddenError('set_topic')));
    expect(await rowCount()).toBe(0);
  });

  it('gives the 3rd place to one of two sets sent at once, and TOPIC_LIMIT to the other', async () => {
    const { topic } = services();
    await topic.set(ROOT, input(THREAD));
    await topic.set(ROOT, input(OTHER));

    const results = await Promise.all([topic.set(ROOT, input(THIRD)), topic.set(ROOT, input(FOURTH))]);

    expect(results.filter((result) => result.isOk())).toHaveLength(1);
    expect(results.flatMap((result) => (result.isErr() ? [result.error] : []))).toEqual([new TopicLimitError(3)]);
    expect((await topic.list())._unsafeUnwrap().topics).toHaveLength(3);
  });
});
