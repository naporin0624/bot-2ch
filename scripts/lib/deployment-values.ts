// Finds values that belong to one deployment and must not be committed (design spec §14): the reference
// deployment's host, Cloudflare account / resource ids, the Access AUD and team domain, workers.dev and route hosts,
// personal email addresses, and R2 S3 endpoints / secret access keys. Placeholders (`<...>`) and reserved names (example, test) pass.

export type Rule = 'author-host' | 'hex-id' | 'resource-uuid' | 'access-aud' | 'access-team' | 'workers-dev' | 'route-host' | 'email' | 'r2-endpoint' | 'r2-secret';

export type Finding = { readonly file: string; readonly line: number; readonly rule: Rule; readonly match: string };

type Hit = { readonly index: number; readonly rule: Rule; readonly match: string };

const AUTHOR_HOST = /(?:[a-z0-9-]+\.)*napochaan\.[a-z]{2,}/gi;
/** `_` is a word character, so `\b` would miss `acct_<hex>`: the id only must not touch another letter or digit. */
const HEX_ID = /(?<![0-9a-z])[0-9a-f]{32}(?![0-9a-z])/gi;
const RESOURCE_UUID = /(?:account|database|zone|d1)[-_]?id["']?(?:\s*[:=]\s*|\s+)["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
const ACCESS_AUD = /ACCESS_AUD["']?\s*[:=]\s*["']?([0-9a-f]{64})(?![0-9a-z])/gi;
const ACCESS_TEAM = /(?<![a-z0-9<>-])([a-z0-9-]+)\.cloudflareaccess\.com/gi;
const WORKERS_DEV = /(?<![a-z0-9<>.-])[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/gi;
/** A wrangler route: a host (a JSON-schema `pattern` is a regex and starts with `^`). */
const ROUTE_HOST = /"pattern"\s*:\s*"((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^"]*)?)"/gi;
/** cloudflare.config.ts `domains` and the BOT2CH_DOMAINS variable that feeds it (the first host is enough to flag the line). */
const CUSTOM_DOMAIN = /(?:BOT2CH_DOMAINS\s*=\s*["']?|domains\s*:\s*\[\s*["'])((?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
/** An all-zero UUID (version and variant digits aside) is a placeholder, such as the local D1 id. */
const PLACEHOLDER_UUID = /^0{8}-0{4}-[0-9]0{3}-[0-9a-f]0{3}-0{12}$/i;
/** The R2 S3 endpoint of one account (its id, or a bucket under it). */
const R2_ENDPOINT = /(?<![a-z0-9<>.{}-])((?:[a-z0-9-]+\.)*[a-z0-9-]+)\.r2\.cloudflarestorage\.com/gi;
/** example / example-* name no account. */
const R2_PLACEHOLDER = /^example(?:-[a-z0-9-]+)?$/i;
/** An R2 API token's secret access key (64 hex). */
const R2_SECRET = /R2_SECRET_ACCESS_KEY["']?\s*[:=]\s*["']?([0-9a-f]{64})(?![0-9a-z])/gi;
const EMAIL = /[a-z0-9._%+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})/gi;

/** RFC 2606 / RFC 6761 names reserved for documentation and tests. */
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org', 'example', 'test', 'invalid', 'localhost', 'users.noreply.github.com'];

const isUnder = (domain: string, reserved: string): boolean => domain === reserved || domain.endsWith(`.${reserved}`);

const RESERVED_TEAMS: ReadonlySet<string> = new Set(['example', 'test']);

const isReservedHost = (host: string): boolean => {
  const name = host.toLowerCase().replace(/\/.*/, '');
  return RESERVED_DOMAINS.some((reserved) => isUnder(name, reserved));
};

const isAllowedEmail = (address: string, domain: string): boolean => /^no-?reply@/i.test(address) || RESERVED_DOMAINS.some((reserved) => isUnder(domain.toLowerCase(), reserved));

const hitsOf = (text: string): readonly Hit[] => [
  ...Array.from(text.matchAll(AUTHOR_HOST), (match) => ({ index: match.index, rule: 'author-host' as const, match: match[0] })),
  ...Array.from(text.matchAll(HEX_ID), (match) => ({ index: match.index, rule: 'hex-id' as const, match: match[0] })),
  ...Array.from(text.matchAll(RESOURCE_UUID))
    .filter((match) => !PLACEHOLDER_UUID.test(match[1] ?? ''))
    .map((match) => ({ index: match.index, rule: 'resource-uuid' as const, match: match[1] ?? match[0] })),
  ...Array.from(text.matchAll(ACCESS_AUD), (match) => ({ index: match.index, rule: 'access-aud' as const, match: match[1] ?? match[0] })),
  ...Array.from(text.matchAll(ACCESS_TEAM))
    .filter((match) => !RESERVED_TEAMS.has((match[1] ?? '').toLowerCase()))
    .map((match) => ({ index: match.index, rule: 'access-team' as const, match: match[0] })),
  ...Array.from(text.matchAll(WORKERS_DEV), (match) => ({ index: match.index, rule: 'workers-dev' as const, match: match[0] })),
  ...Array.from(text.matchAll(ROUTE_HOST))
    .filter((match) => !isReservedHost(match[1] ?? ''))
    .map((match) => ({ index: match.index, rule: 'route-host' as const, match: match[1] ?? match[0] })),
  ...Array.from(text.matchAll(CUSTOM_DOMAIN))
    .filter((match) => !isReservedHost(match[1] ?? ''))
    .map((match) => ({ index: match.index, rule: 'route-host' as const, match: match[1] ?? match[0] })),
  ...Array.from(text.matchAll(R2_ENDPOINT))
    .filter((match) => !R2_PLACEHOLDER.test(match[1] ?? ''))
    .map((match) => ({ index: match.index, rule: 'r2-endpoint' as const, match: match[0] })),
  ...Array.from(text.matchAll(R2_SECRET), (match) => ({ index: match.index, rule: 'r2-secret' as const, match: match[1] ?? match[0] })),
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
