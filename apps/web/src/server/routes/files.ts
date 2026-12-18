import { Hono } from 'hono';
import { z } from 'zod';
import { fileHeaders } from '../files/headers';
import { errorBody, errorHeaders } from '../http-error';
import { attachmentIDSchema } from '@bot-2ch/domain/schemas';
import type { HonoEnv } from '../services/types';
import { validate } from './validate';

export const fileRoutes = new Hono<HonoEnv>().get('/:id', validate('param', z.object({ id: attachmentIDSchema })), async (c) =>
  c.var.services.attachment.open(c.req.valid('param').id).match(
    ({ attachment, body }) => new Response(body, { status: 200, headers: fileHeaders(attachment) }),
    (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error)),
  ),
);
