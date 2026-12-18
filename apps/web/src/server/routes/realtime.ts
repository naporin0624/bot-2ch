import { Hono } from 'hono';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { boardSlugSchema, threadIDSchema } from '../schemas';
import type { HonoEnv, RoomRef } from '../services/types';
import { validate } from './validate';

/** WebSocket upgrades into the Room DO (design spec §2.3); Origin and connection limits are the service's call. */
export const realtimeRoutes = new Hono<HonoEnv>()
  .get('/threads/:id', validate('param', z.object({ id: threadIDSchema })), async (c) => connect(c.var.services, { kind: 'thread', threadID: c.req.valid('param').id }, c.req.raw))
  .get('/boards/:slug', validate('param', z.object({ slug: boardSlugSchema })), async (c) => connect(c.var.services, { kind: 'board', board: c.req.valid('param').slug }, c.req.raw));

const connect = async (services: HonoEnv['Variables']['services'], room: RoomRef, request: Request): Promise<Response> =>
  services.realtime.connect(room, request).match(
    (response) => response,
    (error) => Response.json(errorBody(error), { status: error.statusCode, headers: errorHeaders(error) }),
  );
