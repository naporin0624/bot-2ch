import { MAX_POSTS_PER_THREAD } from './limits';
import type { PostNo } from './model';

// URL and rendering policy for post Markdown (design spec §7). Raw HTML is never rendered; this decides
// which URLs survive react-markdown's urlTransform. A rejected URL becomes '' (react-markdown drops it).

export const LINK_REL = 'nofollow ugc noopener noreferrer';
export const MAX_RENDER_DEPTH = 8;
export const MAX_RENDER_CHARS = 20_000;

/** Link schemes a post may use (rehype-sanitize takes them without the colon). */
export const LINK_SCHEMES = ['http', 'https', 'mailto'] as const;
const LINK_PROTOCOLS: readonly string[] = LINK_SCHEMES.map((scheme) => `${scheme}:`);
const FILES_PREFIX = '/files/';
/** Design spec §7: a ULID-shaped id under /files/, nothing more. */
const ATTACHMENT_PATH = /^\/files\/[0-9A-Z]{26}$/;

export type URLPolicyContext = {
  /** The site's origin, e.g. `https://bbs.example`. */
  readonly origin: string;
  /** Ids of this post's image attachments. */
  readonly imageIDs: ReadonlySet<string>;
};

const resolve = (url: string, origin: string): URL | undefined => (URL.canParse(url, origin) ? new URL(url, origin) : undefined);

/** Images: only this post's image attachments, same origin, normalised to `/files/<ULID>`. */
export const imageURL = (url: string, context: URLPolicyContext): string => {
  const resolved = resolve(url, context.origin);
  if (resolved === undefined || resolved.origin !== context.origin) return '';
  const { pathname } = resolved;
  return ATTACHMENT_PATH.test(pathname) && context.imageIDs.has(pathname.slice(FILES_PREFIX.length)) ? pathname : '';
};

/** Links: http, https and mailto, plus references resolved against the site (paths, fragments). */
export const linkURL = (url: string, origin: string): string => {
  const resolved = resolve(url, origin);
  return resolved !== undefined && LINK_PROTOCOLS.includes(resolved.protocol) ? url : '';
};

/** react-markdown `urlTransform`: `src` follows the image policy, `href` the link policy, anything else is dropped. */
export const transformURL = (url: string, key: string, context: URLPolicyContext): string => {
  if (key === 'src') return imageURL(url, context);
  if (key === 'href') return linkURL(url, context.origin);
  return '';
};

/** `>>N` (or full-width `＞＞N`), the number in group 1. A new global regex per call, so no lastIndex is shared. */
export const replyRefPattern = (): RegExp => /(?:>>|＞＞)([0-9]+)/g;

/** `>>N` anchors in a body, unique and ascending, limited to 1..1000. */
export const parseReplyRefs = (markdown: string): readonly PostNo[] => {
  const numbers = Array.from(markdown.matchAll(replyRefPattern()), (match) => Number(match[1]));
  const valid = numbers.filter((no) => no >= 1 && no <= MAX_POSTS_PER_THREAD);
  return [...new Set(valid)].toSorted((a, b) => a - b).map((no) => no as PostNo);
};
