import type { Nodes, Paragraph, Root, Text } from 'mdast';
import { textOf } from './depth-cap';

// GFM footnotes have no place in a BBS post: their ids collide across posts in one thread and the sanitizer's
// clobber prefix breaks their links. They are shown as the source the author wrote.

const labelOf = (node: { readonly identifier: string; readonly label?: string | null | undefined }): string => node.label ?? node.identifier;

const asSource = (node: Nodes): Nodes => {
  switch (node.type) {
    case 'footnoteReference':
      return { type: 'text', value: `[^${labelOf(node)}]` } satisfies Text;
    case 'footnoteDefinition':
      return { type: 'paragraph', children: [{ type: 'text', value: `[^${labelOf(node)}]: ${textOf(node)}` }] } satisfies Paragraph;
    default:
      return mapNode(node);
  }
};

const mapNode = (node: Nodes): Nodes => ('children' in node ? ({ ...node, children: node.children.map((child: Nodes) => asSource(child)) } as Nodes) : node);

/** remark plugin: footnote references and definitions become their source text. */
export const remarkFootnotesAsText =
  () =>
  (tree: Root): Root =>
    mapNode(tree) as Root;
