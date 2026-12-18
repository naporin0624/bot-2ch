// Finds values that belong to one deployment and must not be committed (design spec §14): the reference
// deployment's host, Cloudflare account / resource ids and personal email addresses.

export type Rule = 'author-host' | 'hex-id' | 'resource-uuid' | 'email';

export type Finding = { readonly file: string; readonly line: number; readonly rule: Rule; readonly match: string };

type Hit = { readonly index: number; readonly rule: Rule; readonly match: string };

const AUTHOR_HOST = /(?:[a-z0-9-]+\.)*napochaan\.[a-z]{2,}/gi;
const HEX_ID = /\b[0-9a-f]{32}\b/gi;
const RESOURCE_UUID = /(?:account_id|database_id|zone_id)["']?\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const EMAIL = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})/gi;

/** RFC 2606 / RFC 6761 names reserved for documentation and tests. */
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org', 'example', 'test', 'invalid', 'localhost', 'users.noreply.github.com'];

const isUnder = (domain: string, reserved: string): boolean => domain === reserved || domain.endsWith(`.${reserved}`);

const isAllowedEmail = (address: string, domain: string): boolean => /^no-?reply@/i.test(address) || RESERVED_DOMAINS.some((reserved) => isUnder(domain.toLowerCase(), reserved));

const hitsOf = (text: string): readonly Hit[] => [
  ...Array.from(text.matchAll(AUTHOR_HOST), (match) => ({ index: match.index, rule: 'author-host' as const, match: match[0] })),
  ...Array.from(text.matchAll(HEX_ID), (match) => ({ index: match.index, rule: 'hex-id' as const, match: match[0] })),
  ...Array.from(text.matchAll(RESOURCE_UUID), (match) => ({ index: match.index, rule: 'resource-uuid' as const, match: match[1] ?? match[0] })),
  ...Array.from(text.matchAll(EMAIL))
    .filter((match) => !isAllowedEmail(match[0], match[1] ?? ''))
    .map((match) => ({ index: match.index, rule: 'email' as const, match: match[0] })),
];

export const scanText = (file: string, text: string): readonly Finding[] => {
  if (text.includes('\u0000')) return [];
  return text.split('\n').flatMap((content, index) =>
    hitsOf(content)
      .toSorted((a, b) => a.index - b.index)
      .map((hit) => ({ file, line: index + 1, rule: hit.rule, match: hit.match })),
  );
};
