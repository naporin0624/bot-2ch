import { Hono } from 'hono';
import { z } from 'zod';
import { fileHeaders, partialHeaders, unsatisfiableHeaders } from '../files/headers';
import { errorBody, errorHeaders } from '../http-error';
import { attachmentIDSchema } from '@bot-2ch/domain/schemas';
import type { AttachmentContent, HonoEnv, RangeRequest } from '../services/types';
import { validate } from './validate';

const rangeRequest = (range: string | undefined, ifRange: string | undefined): RangeRequest => ({
  ...(range === undefined ? {} : { range }),
  ...(ifRange === undefined ? {} : { ifRange }),
});

const toResponse = (content: AttachmentContent): Response => {
  switch (content.kind) {
    case 'whole':
      return new Response(content.body, { status: 200, headers: fileHeaders(content.attachment) });
    case 'part':
      return new Response(content.body, { status: 206, headers: partialHeaders(content.attachment, content.range) });
    case 'unsatisfiable':
      return new Response(null, { status: 416, headers: unsatisfiableHeaders(content.attachment) });
    default: {
      const _exhaustive: never = content;
      return _exhaustive;
    }
  }
};

export const fileRoutes = new Hono<HonoEnv>().get('/:id', validate('param', z.object({ id: attachmentIDSchema })), async (c) =>
  c.var.services.attachment
    .open(c.req.valid('param').id, rangeRequest(c.req.header('range'), c.req.header('if-range')))
    .match(toResponse, (error) => c.json(errorBody(error), error.statusCode, errorHeaders(error))),
);
