import type { Nodes, Root, Text } from 'mdast';

// GFM footnotes have no place in a BBS post: their ids collide across posts in one thread and the sanitizer's
// clobber prefix breaks their links. They are shown as the source the author wrote,
// with the links, code and lists of a definition still drawn.

const labelOf = (node: { readonly identifier: string; readonly label?: string | null | undefined }): string => node.label ?? node.identifier;

/** The label goes on the first line of the definition, whose blocks take its place as they are. */
const labelled = (label: string, blocks: readonly Nodes[]): readonly Nodes[] => {
  const text: Text = { type: 'text', value: `[^${label}]: ` };
  const [first, ...rest] = blocks;
  if (first?.type !== 'paragraph') return [{ type: 'paragraph', children: [text] }, ...blocks];
  return [{ ...first, children: [text, ...first.children] }, ...rest];
};

const asSource = (node: Nodes): readonly Nodes[] => {
  switch (node.type) {
    case 'footnoteReference':
      return [{ type: 'text', value: `[^${labelOf(node)}]` }];
    case 'footnoteDefinition':
      return labelled(
        labelOf(node),
        node.children.flatMap((child) => asSource(child)),
      );
    default:
      return [mapNode(node)];
  }
};

const mapNode = (node: Nodes): Nodes => ('children' in node ? ({ ...node, children: node.children.flatMap((child: Nodes) => asSource(child)) } as Nodes) : node);

/** remark plugin: footnote references and definitions become their source text. */
export const remarkFootnotesAsText =
  () =>
  (tree: Root): Root =>
    mapNode(tree) as Root;
