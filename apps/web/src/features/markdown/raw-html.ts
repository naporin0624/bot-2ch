import type { Nodes, Root } from 'mdast';

// Raw HTML is never rendered (design spec §7). react-markdown would drop it silently; showing it as the text the
// author wrote keeps a post readable (`<br>` in a bot's answer) without giving it any power.

/** Parents whose children are flow content: block html there becomes a paragraph (pre-wrap keeps its lines). */
const FLOW: ReadonlySet<string> = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

const asText = (value: string, flow: boolean): Nodes => (flow ? { type: 'paragraph', children: [{ type: 'text', value }] } : { type: 'text', value });

const mapNode = (node: Nodes): Nodes => {
  if (!('children' in node)) return node;
  const flow = FLOW.has(node.type);
  // A paragraph replaces html only in flow content and text only in phrasing content, so models are kept.
  return { ...node, children: node.children.map((child: Nodes) => (child.type === 'html' ? asText(child.value, flow) : mapNode(child))) } as Nodes;
};

/** remark plugin: every `html` node becomes a `text` node with the same source. */
export const remarkRawHTMLAsText =
  () =>
  (tree: Root): Root =>
    mapNode(tree) as Root;
