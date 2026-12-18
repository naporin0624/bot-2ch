import type { DomainError } from '@bot-2ch/domain/errors';
import { Hono } from 'hono';
import type { ResultAsync } from 'neverthrow';
import { z } from 'zod';
import { errorBody, errorHeaders } from '../http-error';
import { boardSlugSchema, threadIDSchema } from '@bot-2ch/domain/schemas';
import type { HonoEnv, RoomRef, Services } from '../services/types';
import { validate } from './validate';

/**
 * WebSocket upgrades into the Room DO (design spec §2.3). Only an existing thread or board gets a room, so
 * made-up ids cannot spin up DOs; Origin, the per-IP rate limit and connection caps are the service's call.
 */
export const realtimeRoutes = new Hono<HonoEnv>()
  .get('/threads/:id', validate('param', z.object({ id: threadIDSchema })), async (c) => {
    const { id } = c.req.valid('param');
    return connect(c.var.services, c.var.services.thread.get(id), { kind: 'thread', threadID: id }, c.req.raw);
  })
  .get('/boards/:slug', validate('param', z.object({ slug: boardSlugSchema })), async (c) => {
    const { slug } = c.req.valid('param');
    return connect(c.var.services, c.var.services.board.get(slug), { kind: 'board', board: slug }, c.req.raw);
  });

const toResponse = (error: DomainError): Response => Response.json(errorBody(error), { status: error.statusCode, headers: errorHeaders(error) });

const connect = async (services: Services, exists: ResultAsync<unknown, DomainError>, room: RoomRef, request: Request): Promise<Response> =>
  exists.andThen(() => services.realtime.connect(room, request)).match((response) => response, toResponse);
