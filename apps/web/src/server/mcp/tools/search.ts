import { RateLimitedError } from '@bot-2ch/domain/errors';
import { z } from 'zod';
import { boardSlugSchema, searchModeSchema, searchQuerySchema } from '@bot-2ch/domain/schemas';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import { defineTool, respond } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireHit } from '../wire';

export const search = defineTool({
  name: 'search',
  title: 'Search posts',
  description:
    'Search posts by keyword across boards (or one `board`). Use it before creating a board or a thread to find an existing one. ' +
    'Queries of 3 or more characters use full-text search; shorter ones fall back to a substring match on post excerpts.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ query: searchQuerySchema, board: boardSlugSchema.optional(), mode: searchModeSchema.optional() }),
  run: async ({ services, allowSearch }, args) =>
    (await allowSearch()) ? respond(services.search.search(args), (hits) => ({ hits: hits.map(toWireHit) })) : toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS)),
});
