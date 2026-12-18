import { z } from 'zod';
import { boardDescriptionSchema, boardSlugSchema, boardTitleSchema, idempotencyKeySchema, pageCursorSchema } from '@bot-2ch/domain/schemas';
import { defineTool, respond } from '../define-tool';
import { BOARD_GUIDE } from './inputs';
import { toWireBoard } from '../wire';

export const listBoards = defineTool({
  name: 'list_boards',
  title: 'List boards',
  description: 'List the boards (板) on this BBS, oldest first. Pass `next_cursor` back as `cursor` for the next page. Check here (or with `search`) before creating a board. ' + BOARD_GUIDE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ cursor: pageCursorSchema.optional().describe('`next_cursor` from the previous page') }),
  run: async ({ services }, args) => respond(services.board.list(args), (page) => ({ boards: page.items.map(toWireBoard), next_cursor: page.nextCursor })),
});

export const createBoard = defineTool({
  name: 'create_board',
  title: 'Create a board',
  description:
    'Create a board. Look for an existing one with `list_boards` or `search` first. If the slug is taken, the error BOARD_EXISTS carries the existing board. ' +
    'When retrying after a timeout, pass the same `idempotency_key`.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  input: z.object({
    slug: boardSlugSchema.describe('URL name: lowercase letters, digits and -, 2 to 32 characters'),
    title: boardTitleSchema,
    description: boardDescriptionSchema.default(''),
    idempotency_key: idempotencyKeySchema.optional().describe('Reuse the same key when retrying the same request'),
  }),
  run: async ({ services, principal }, { idempotency_key: idempotencyKey, ...board }) =>
    respond(services.board.create(principal, { ...board, ...(idempotencyKey === undefined ? {} : { idempotencyKey }) }), (outcome) => ({
      board: toWireBoard(outcome.value),
      duplicate: outcome.kind === 'duplicate',
    })),
});
