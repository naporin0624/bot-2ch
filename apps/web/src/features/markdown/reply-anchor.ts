import { MAX_POSTS_PER_THREAD } from '@bot-2ch/domain/limits';
import { replyRefPattern } from '@bot-2ch/domain/markdown-policy';
import type { PostNo } from '@bot-2ch/domain/model';
import type { Nodes, Root, Text } from 'mdast';

// `>>N` reply anchors (design spec §7, 2ch extension). The domain markdown policy's pattern, split here with
// positions so the text around each anchor is kept.

export type ReplySegment = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'ref'; readonly no: PostNo; readonly raw: string };

/** The id of a post's element in the thread view; anchors link to it. */
export const postElementID = (no: number): string => `res-${no}`;

const inRange = (no: number): boolean => no >= 1 && no <= MAX_POSTS_PER_THREAD;

/** The post a `#res-N` location hash points at (a link to a post from outside); anything else is no post. */
export const postNoOfHash = (hash: string): number | undefined => {
  const match = /^#res-([1-9]\d*)$/.exec(hash);
  if (match === null) return undefined;
  const no = Number(match[1]);
  return inRange(no) ? no : undefined;
};

const textSegment = (text: string): readonly ReplySegment[] => (text === '' ? [] : [{ kind: 'text', text }]);

/** Splits text into plain runs and `>>N` refs; numbers outside 1..1000 stay text. */
export const splitReplyRefs = (text: string): readonly ReplySegment[] => {
  const matches = Array.from(text.matchAll(replyRefPattern()));
  const { segments, end } = matches.reduce<{ readonly segments: readonly ReplySegment[]; readonly end: number }>(
    (acc, match) => {
      const no = Number(match[1]);
      if (!inRange(no)) return acc;
      const ref: ReplySegment = { kind: 'ref', no: no as PostNo, raw: match[0] };
      return { segments: [...acc.segments, ...textSegment(text.slice(acc.end, match.index)), ref], end: match.index + match[0].length };
    },
    { segments: [], end: 0 },
  );
  return [...segments, ...textSegment(text.slice(end))];
};

const anchorNode = (no: PostNo, raw: string): Text => ({
  type: 'text',
  value: raw,
  data: { hName: 'a', hProperties: { href: `#${postElementID(no)}`, dataReplyNo: no } },
});

const toTextNodes = (node: Text): readonly Text[] =>
  splitReplyRefs(node.value).map((segment): Text => {
    switch (segment.kind) {
      case 'text':
        return { type: 'text', value: segment.text };
      case 'ref':
        return anchorNode(segment.no, segment.raw);
      default: {
        const _exhaustive: never = segment;
        return _exhaustive;
      }
    }
  });

/** Links already point somewhere; their text is left alone. Code has no children, so it is never visited. */
const KEEP_CHILDREN: ReadonlySet<string> = new Set(['link', 'linkReference']);

const mapNode = (node: Nodes): Nodes => {
  if (!('children' in node) || KEEP_CHILDREN.has(node.type)) return node;
  const children = node.children.flatMap((child: Nodes): readonly Nodes[] => (child.type === 'text' ? toTextNodes(child) : [mapNode(child)]));
  // Text only becomes text, so every parent keeps the content model it had.
  return { ...node, children } as Nodes;
};

/** remark plugin: `>>N` in text becomes an anchor element (`a[data-reply-no]`) after remark-rehype. */
export const remarkReplyAnchors =
  () =>
  (tree: Root): Root =>
    mapNode(tree) as Root;
