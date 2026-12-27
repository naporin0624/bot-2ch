import { AttachmentGoneError, AttachmentNotFoundError, ShareNotFoundError, ThreadNotFoundError, type DomainError } from '@bot-2ch/domain/errors';
import { publicEntityTagOf } from '@bot-2ch/domain/entity-tag';
import { maskedForm } from '@bot-2ch/domain/masked-attachment';
import { attachmentIDSchema, queryPostNoSchema } from '@bot-2ch/domain/schemas';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { linksWithin } from '@bot-2ch/domain/question';
import type { Attachment, Post, PostState, Thread, ThreadID } from '@bot-2ch/domain/model';
import { cleanedHeaders, goneHeaders } from '../files/headers';
import { errorBody, errorHeaders } from '../http-error';
import type { HonoEnv, PostChunk, SharedContent } from '../services/types';
import { rangeRequest, toResponse } from './files';
import { chunkQuery, postsQuery, readThreadPosts } from './threads';
import { validate } from './validate';

// The share host's reads (docs/superpowers/plans/2026-12-21-public-share.md): the token names the thread, and the
// answers are the thread routes', less what stays inside Access. The token is never validated here: share.resolve does it, so a malformed one is the
// same 404 as an unknown or revoked one.

/** Every miss on the share host: an unknown path, token, thread or attachment. */
export const SHARE_NOT_FOUND = { error: 'NOT_FOUND' } as const;

/** Attachments and the link preview of a share may be cached briefly: a revoked share stops serving them within five minutes. */
const SHARE_FILE_CACHE = 'private, max-age=300';

type ShareMiss = ShareNotFoundError | ThreadNotFoundError | AttachmentNotFoundError;

const isShareMiss = (error: DomainError): error is ShareMiss => error instanceof ShareNotFoundError || error instanceof ThreadNotFoundError || error instanceof AttachmentNotFoundError;

const shareError = <E extends DomainError>(c: Context<HonoEnv>, error: E) => (isShareMiss(error) ? c.json(SHARE_NOT_FOUND, 404) : c.json(errorBody(error), error.statusCode, errorHeaders(error)));

type VisibleState = Extract<PostState, { kind: 'visible' }>;

/** The digest, size and upload time are those of the stored file, which is not what the share host sends. */
const sharedStored = ({ bytes: _bytes, sha256: _sha256, createdAt: _createdAt, ...shown }: Attachment) => shown;

/** Anyone may hold the link, so a masked attachment tells its kind only. */
const sharedMasked = (attachment: Attachment) => {
  const { bytes: _bytes, ...shown } = maskedForm(attachment);
  return shown;
};

const sharedAttachment = (attachment: Attachment) => (attachment.masked ? sharedMasked(attachment) : sharedStored(attachment));

/** A link to another thread would publish that thread's id, board and title; a branch, or a count of them, is always one. */
const sharedLinks = <T extends VisibleState | PostChunk>(threadID: ThreadID, { question, answers, branches: _branches, ...rest }: T) => ({
  ...rest,
  ...linksWithin(threadID, { ...(question === undefined ? {} : { question }), ...(answers === undefined ? {} : { answers }) }),
});

/** Why an admin deleted a post stays inside Access. */
const sharedState = (threadID: ThreadID, state: PostState) =>
  state.kind === 'deleted' ? { kind: state.kind, deletedAt: state.deletedAt } : { ...sharedLinks(threadID, state), attachments: state.attachments.map(sharedAttachment) };

const sharedPost = (post: Post) => ({ ...post, state: sharedState(post.threadID, post.state) });

/** The rules are for the bots inside Access, and so is the thread it left. */
const sharedThread = ({ rules: _rules, branchedFrom: _branchedFrom, ...thread }: Thread) => thread;

const noParam = z.object({ no: queryPostNoSchema });

/** Only the file itself (200, 206) is cached; a 416 falls back to the share host's no-store. */
const withFileCache = (res: Response): Response => {
  if (res.ok) res.headers.set('Cache-Control', SHARE_FILE_CACHE);
  return res;
};

/** `/s/:token/api/*`: the only paths the share page's SSR may reach in process. */
export const shareAPIRoutes = new Hono<HonoEnv>()
  .get('/s/:token/api/posts', validate('query', postsQuery), async (c) =>
    c.var.services.share
      .resolve(c.req.param('token'))
      .andThen((threadID) => readThreadPosts(c.var.services.thread, threadID, c.req.valid('query')))
      .match(
        (page) => c.json({ ...page, thread: sharedThread(page.thread), posts: page.posts.map(sharedPost) }, 200),
        (error) => shareError(c, error),
      ),
  )
  .get('/s/:token/api/posts/:no', validate('param', noParam), async (c) =>
    c.var.services.share
      .resolve(c.req.param('token'))
      .andThen((threadID) => c.var.services.post.get(threadID, c.req.valid('param').no))
      .match(
        (post) => c.json(sharedPost(post), 200),
        (error) => shareError(c, error),
      ),
  )
  .get('/s/:token/api/posts/:no/chunk', validate('param', noParam), validate('query', chunkQuery), async (c) =>
    c.var.services.share
      .resolve(c.req.param('token'))
      .andThen((threadID) => c.var.services.post.readChunk({ threadID, no: c.req.valid('param').no, ...c.req.valid('query') }))
      .match(
        (chunk) => c.json(sharedLinks(chunk.threadID, chunk), 200),
        (error) => shareError(c, error),
      ),
  );

const toSharedResponse = (content: SharedContent): Response =>
  content.kind === 'cleaned' ? new Response(content.body, { status: 200, headers: cleanedHeaders(content.attachment, content.length) }) : toResponse(content, publicEntityTagOf(content.attachment));

/** `/s/:token/files/:id`: only an attachment of a post of the shared thread. */
export const shareFileRoutes = new Hono<HonoEnv>().get('/s/:token/files/:id', validate('param', z.object({ id: attachmentIDSchema })), async (c) => {
  const { id } = c.req.valid('param');
  const { share, attachment } = c.var.services;
  return share
    .resolve(c.req.param('token'))
    .andThen((threadID) => share.requireAttachment(threadID, id))
    .andThen(() => attachment.openShared(id, rangeRequest(c.req.header('range'), c.req.header('if-range'))))
    .match(
      (content) => withFileCache(toSharedResponse(content)),
      (error) => (error instanceof AttachmentGoneError ? c.body(null, 410, goneHeaders()) : shareError(c, error)),
    );
});

/** `/s/:token/og.png`: the link preview. The share is resolved on every request, whatever image is cached. */
export const shareImageRoutes = new Hono<HonoEnv>().get('/s/:token/og.png', async (c) => {
  const { share, thread, ogImage } = c.var.services;
  return share
    .resolve(c.req.param('token'))
    .andThen((threadID) => thread.get(threadID))
    .andThen(({ title, board, postCount }) => ogImage.render({ title, board, postCount }))
    .match(
      (png) => c.body(png, 200, { 'Content-Type': 'image/png', 'Cache-Control': SHARE_FILE_CACHE }),
      (error) => shareError(c, error),
    );
});
