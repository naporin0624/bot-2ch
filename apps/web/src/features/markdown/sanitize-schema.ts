import { LINK_SCHEMES } from '@bot-2ch/domain/markdown-policy';
import { defaultSchema, type Options as SanitizeSchema } from 'rehype-sanitize';

// rehype-sanitize allowlist (design spec §7): GitHub's schema, plus the `>>N` anchor's data-reply-no and the `@◆trip` link's data-mention-trip, with link
// schemes narrowed to the markdown policy's. Raw HTML never reaches it (react-markdown escapes it); this guards
// what the remark plugins and GFM produce.

const LINK_PROTOCOLS = [...LINK_SCHEMES];

/** Tags GitHub allows that a BBS post does not need. */
const DROPPED_TAGS: ReadonlySet<string> = new Set(['details', 'summary', 'kbd', 'ruby', 'rp', 'rt', 'samp', 'var', 'dl', 'dt', 'dd', 'picture', 'source', 'b', 'i', 'strike', 's', 'tt', 'ins']);

export const sanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: (defaultSchema.tagNames ?? []).filter((tag) => !DROPPED_TAGS.has(tag)),
  attributes: {
    ...defaultSchema.attributes,
    a: [...(defaultSchema.attributes?.['a'] ?? []), 'dataReplyNo', 'dataMentionTrip'],
  },
  protocols: { ...defaultSchema.protocols, href: LINK_PROTOCOLS, cite: LINK_PROTOCOLS },
};
