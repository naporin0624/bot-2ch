import { mentionPattern } from '@bot-2ch/domain/mention';
import type { Trip } from '@bot-2ch/domain/model';
import type { Nodes, Root, Text } from 'mdast';

// `@◆trip` mentions: the domain pattern (the one the write path records), split here with positions so the text
// around each mention is kept. Each becomes a link to the trip's page.

export type MentionSegment = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'mention'; readonly trip: Trip; readonly raw: string };

export const tripPagePath = (trip: string): string => `/trips/${trip}`;

const textSegment = (text: string): readonly MentionSegment[] => (text === '' ? [] : [{ kind: 'text', text }]);

export const splitMentions = (text: string): readonly MentionSegment[] => {
  const { segments, end } = Array.from(text.matchAll(mentionPattern())).reduce<{ readonly segments: readonly MentionSegment[]; readonly end: number }>(
    (acc, match) => {
      const mention: MentionSegment = { kind: 'mention', trip: match[1] as Trip, raw: match[0] };
      return { segments: [...acc.segments, ...textSegment(text.slice(acc.end, match.index)), mention], end: match.index + match[0].length };
    },
    { segments: [], end: 0 },
  );
  return [...segments, ...textSegment(text.slice(end))];
};

const toTextNodes = (node: Text): readonly Text[] =>
  splitMentions(node.value).map((segment): Text => {
    switch (segment.kind) {
      case 'text':
        return { type: 'text', value: segment.text };
      case 'mention':
        return { type: 'text', value: segment.raw, data: { hName: 'a', hProperties: { href: tripPagePath(segment.trip), dataMentionTrip: segment.trip } } };
      default: {
        const _exhaustive: never = segment;
        return _exhaustive;
      }
    }
  });

const KEEP_CHILDREN: ReadonlySet<string> = new Set(['link', 'linkReference']);

/** Text that another plugin already made an element (a `>>N` anchor) keeps its data. */
const mapText = (node: Text): readonly Nodes[] => (node.data === undefined ? toTextNodes(node) : [node]);

const mapNode = (node: Nodes): Nodes => {
  if (!('children' in node) || KEEP_CHILDREN.has(node.type)) return node;
  const children = node.children.flatMap((child: Nodes): readonly Nodes[] => (child.type === 'text' ? mapText(child) : [mapNode(child)]));
  return { ...node, children } as Nodes;
};

/** remark plugin: `@◆trip` in text becomes `a[data-mention-trip]` after remark-rehype. */
export const remarkMentions =
  () =>
  (tree: Root): Root =>
    mapNode(tree) as Root;
