import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';
import type { Nodes, Paragraph, Root, Text } from 'mdast';

// Nesting cap (design spec §7): a node deeper than MAX_RENDER_DEPTH ancestors is rendered as its plain text,
// so a body of 10 000 nested `>` cannot blow up the React tree.

/** Plain text of a subtree (text, inline code and code values). */
export const textOf = (node: Nodes): string => {
  if ('children' in node) return node.children.map((child: Nodes) => textOf(child)).join('');
  return 'value' in node ? node.value : '';
};

/** Phrasing nodes that have children (leaves are never flattened). */
const PHRASING: ReadonlySet<string> = new Set(['emphasis', 'strong', 'delete', 'link', 'linkReference']);

const text = (node: Nodes): Text => ({ type: 'text', value: textOf(node) });
const paragraph = (node: Nodes): Paragraph => ({ type: 'paragraph', children: [text(node)] });

/** The flat stand-in for a node at the cap; list items keep their item so the list stays a list. */
const flatten = (node: Nodes): Nodes => {
  if (PHRASING.has(node.type)) return text(node);
  if (node.type === 'listItem') return { ...node, children: [paragraph(node)] };
  return paragraph(node);
};

const capNode = (node: Nodes, depth: number, max: number): Nodes => {
  if (!('children' in node)) return node;
  if (depth >= max) return flatten(node);
  const children = node.children.map((child: Nodes) => capNode(child, depth + 1, max));
  // Children are capped in place, so each parent keeps its content model.
  return { ...node, children } as Nodes;
};

/** remark plugin; `max` defaults to the domain's MAX_RENDER_DEPTH. */
export const remarkDepthCap =
  (max: number = MAX_RENDER_DEPTH) =>
  (tree: Root): Root =>
    capNode(tree, 0, max) as Root;
