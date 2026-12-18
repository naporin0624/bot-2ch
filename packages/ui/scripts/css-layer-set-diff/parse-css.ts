export type CssNode = { readonly kind: 'statement'; readonly text: string } | { readonly kind: 'block'; readonly prelude: string; readonly body: string };

type Scan = { readonly nodes: readonly CssNode[]; readonly depth: number; readonly start: number; readonly bodyStart: number; readonly prelude: string };

const statementOf = (text: string): readonly CssNode[] => (text.trim() === '' ? [] : [{ kind: 'statement', text: text.trim() }]);

const skipQuoted = (css: string, from: number): number => {
  const quote = css[from];
  let i = from + 1;
  while (i < css.length && css[i] !== quote) i = i + (css[i] === '\\' ? 2 : 1);
  return i;
};

const step = (css: string, i: number, scan: Scan): Scan => {
  switch (css[i]) {
    case '{':
      return scan.depth === 0 ? { ...scan, depth: 1, bodyStart: i + 1, prelude: css.slice(scan.start, i).trim() } : { ...scan, depth: scan.depth + 1 };
    case '}': {
      if (scan.depth !== 1) return { ...scan, depth: scan.depth - 1 };
      const block: CssNode = { kind: 'block', prelude: scan.prelude, body: css.slice(scan.bodyStart, i) };
      return { ...scan, nodes: [...scan.nodes, block], depth: 0, start: i + 1 };
    }
    case ';':
      return scan.depth === 0 ? { ...scan, nodes: [...scan.nodes, ...statementOf(css.slice(scan.start, i + 1))], start: i + 1 } : scan;
    default:
      return scan;
  }
};

// Splits CSS text into its top-level statements and blocks by brace depth; strings, escapes and comments never count.
export const splitTopLevel = (css: string): readonly CssNode[] => {
  let scan: Scan = { nodes: [], depth: 0, start: 0, bodyStart: 0, prelude: '' };
  let i = 0;
  while (i < css.length) {
    const char = css[i];
    if (char === '\\') i = i + 1;
    else if (char === '"' || char === "'") i = skipQuoted(css, i);
    else if (char === '/' && css[i + 1] === '*') i = css.indexOf('*/', i + 2) < 0 ? css.length : css.indexOf('*/', i + 2) + 1;
    else scan = step(css, i, scan);
    i = i + 1;
  }
  return [...scan.nodes, ...(scan.depth === 0 ? statementOf(css.slice(scan.start)) : [])];
};

export const hasNestedBlocks = (body: string): boolean => splitTopLevel(body).some((node) => node.kind === 'block');
