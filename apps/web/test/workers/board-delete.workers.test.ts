import { UnauthorizedError } from '@bot-2ch/domain/errors';
import type { BoardSlug, Principal } from '@bot-2ch/domain/model';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { errAsync, okAsync } from 'neverthrow';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import type { RealtimeService, RealtimeSignal } from '../../src/server/services/types';
import { makeWriteServices } from '../../src/server/write-services';
import { resetDB } from './seed';

// DELETE /api/boards/:slug through the whole app (accessAuth's development principal, CSRF, validator) into the
// real moderation service on local D1: the same guard as MCP delete_board.

const DEV = 'dev@localhost' as Principal;
const SLUG = 'news' as BoardSlug;

let signals: readonly RealtimeSignal[] = [];
const realtime: RealtimeService = {
  notify: (signal) => {
    signals = [...signals, signal];
    return okAsync(undefined);
  },
  connect: () => okAsync(new Response(null)),
};

const appFor = (admins: string) => {
  const bindings = { ...env, ENVIRONMENT: 'development', ADMIN_PRINCIPALS: admins, TRIP_PEPPER: 'test-pepper', RATE_LIMITER: { limit: async () => ({ success: true }) } } as Env;
  const app = createApp((b, ctx) => ({ ...makeWriteServices(b, ctx, realtime), realtime }), {
    verifyAccessToken: () => errAsync(new UnauthorizedError()),
    print: () => undefined,
    renderPage: () => new Response('page'),
  });
  return {
    bindings,
    request: async (path: string, init: RequestInit = {}) => {
      const ctx = createExecutionContext();
      const res = await app.fetch(new Request(`https://bbs.example${path}`, init), bindings, ctx);
      await waitOnExecutionContext(ctx);
      return res;
    },
  };
};

const deleteInit: RequestInit = {
  method: 'DELETE',
  headers: { origin: 'https://bbs.example', 'x-bot2ch-csrf': '1', 'content-type': 'application/json' },
  body: JSON.stringify({ reason: 'closed' }),
};

beforeEach(async () => {
  await resetDB();
  signals = [];
  const { bindings } = appFor('');
  const services = makeWriteServices(bindings, createExecutionContext(), realtime);
  await services.board.create(DEV, { slug: SLUG, title: 'News', description: '' });
  signals = [];
});

describe('DELETE /api/boards/:slug on local D1', () => {
  it('lets an admin delete the board; it is gone from the API and the board room hears it', async () => {
    const admin = appFor(DEV);

    expect((await admin.request('/api/viewer').then(async (res) => res.json())) as unknown).toEqual({ admin: true });
    const res = await admin.request(`/api/boards/${SLUG}`, deleteInit);

    expect(res.status).toBe(200);
    expect((await admin.request(`/api/boards/${SLUG}`)).status).toBe(404);
    expect(signals).toEqual([{ kind: 'boardDeleted', board: SLUG }]);
    expect((await admin.request(`/api/boards/${SLUG}`, deleteInit)).status).toBe(404);
  });

  it('refuses everyone else with 403 and leaves the board', async () => {
    const viewer = appFor('root@example.com');

    expect((await viewer.request('/api/viewer').then(async (res) => res.json())) as unknown).toEqual({ admin: false });
    const res = await viewer.request(`/api/boards/${SLUG}`, deleteInit);

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'FORBIDDEN' });
    expect((await viewer.request(`/api/boards/${SLUG}`)).status).toBe(200);
    expect(signals).toEqual([]);
  });
});
