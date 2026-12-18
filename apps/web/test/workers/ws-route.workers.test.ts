import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { Thread } from '@bot-2ch/domain/model';
import { errAsync, okAsync } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { makeRealtimeService } from '../../src/server/services/realtime/index';
import { unimplementedServices } from '../../src/server/services/unimplemented';

// GET /ws/* through the whole Hono app (request log, accessAuth, validator) into the Room DO: the 101 and its
// webSocket must survive the middleware.

const THREAD_ID = '01JFZ8Y3X5K7M9N0P1Q2R3S4TD';

const app = createApp(
  (bindings, ctx) => ({
    ...unimplementedServices,
    thread: { ...unimplementedServices.thread, get: () => okAsync({ id: THREAD_ID } as Thread) },
    realtime: makeRealtimeService({ room: bindings.ROOM, waitUntil: (promise) => ctx.waitUntil(promise), environment: bindings.ENVIRONMENT, allowConnection: () => okAsync(true) }),
  }),
  {
    verifyAccessToken: () => errAsync(new UnauthorizedError()),
    print: () => undefined,
    renderPage: () => new Response('page'),
  },
);

const devEnv = { ...env, ENVIRONMENT: 'development' };

describe('GET /ws/threads/:id through the app', () => {
  it('upgrades into the Room DO', async () => {
    const res = await app.fetch(new Request(`https://bbs.example/ws/threads/${THREAD_ID}`, { headers: { upgrade: 'websocket', origin: 'https://bbs.example' } }), devEnv, createExecutionContext());

    expect(res.status).toBe(101);
    expect(res.webSocket).not.toBeNull();
    res.webSocket?.accept();
    res.webSocket?.close(1000, 'done');
  });

  it('answers 403 to another origin', async () => {
    const res = await app.fetch(new Request(`https://bbs.example/ws/threads/${THREAD_ID}`, { headers: { upgrade: 'websocket', origin: 'https://evil.example' } }), devEnv, createExecutionContext());

    expect(res.status).toBe(403);
  });
});
