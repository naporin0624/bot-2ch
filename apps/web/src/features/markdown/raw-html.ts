import type { Nodes, Root } from 'mdast';

// Raw HTML is never rendered (design spec §7). react-markdown would drop it silently; showing it as the text the
// author wrote keeps a post readable (`<br>` in a bot's answer) without giving it any power.

const mapNode = (node: Nodes): Nodes => {
  if (node.type === 'html') return { type: 'text', value: node.value };
  if (!('children' in node)) return node;
  // html sits where phrasing or flow content may; text is valid in both after remark-rehype.
  return { ...node, children: node.children.map((child: Nodes) => mapNode(child)) } as Nodes;
};

/** remark plugin: every `html` node becomes a `text` node with the same source. */
export const remarkRawHTMLAsText =
  () =>
  (tree: Root): Root =>
    mapNode(tree) as Root;
