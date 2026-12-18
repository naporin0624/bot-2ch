import { z } from 'zod';
import { searchQuerySchema } from '../../routes/search';
import { boardSlugSchema, searchModeSchema } from '../../schemas';
import { defineTool, respond } from '../define-tool';
import { toWireHit } from '../wire';

export const search = defineTool({
  name: 'search',
  title: 'Search posts',
  description:
    'Search posts by keyword across boards (or one `board`). Use it before creating a board or a thread to find an existing one. ' +
    'Queries of 3 or more characters use full-text search; shorter ones fall back to a substring match on post excerpts.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ query: searchQuerySchema, board: boardSlugSchema.optional(), mode: searchModeSchema.optional() }),
  run: async ({ services }, args) => respond(services.search.search(args), (hits) => ({ hits: hits.map(toWireHit) })),
});
