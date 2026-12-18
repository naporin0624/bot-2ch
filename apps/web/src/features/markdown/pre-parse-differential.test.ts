import type { Nodes, Root } from 'mdast';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { FENCED_MAX_DELIMITERS, FENCED_MAX_DEPTH, FENCED_MAX_RUN, MAX_DELIMITERS, MAX_DELIMITER_RUN, lineKinds, prepareMarkdown } from './pre-parse';

// Differential tests: the pre-parser against the parser react-markdown runs (remark + GFM). A remark plugin
// placed first sees the raw mdast, before any transform (and before the depth cap).

/** mulberry32: a seeded PRNG, so a failing input is reproducible from the seed. */
const random = (seed: number) => {
  let a = seed;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

type Pick = <T>(items: readonly T[]) => T;

const picker =
  (next: () => number): Pick =>
  <T>(items: readonly T[]): T =>
    items[Math.floor(next() * items.length)] as T;

const parse = (markdown: string): Root => {
  let tree: Root = { type: 'root', children: [] };
  const capture = () => (root: Root) => {
    tree = structuredClone(root);
  };
  renderToString(createElement(Markdown, { remarkPlugins: [remarkGfm, capture] }, markdown));
  return tree;
};

const LONG = MAX_DELIMITER_RUN + 5;

/** A fence line: either char, short to long, indented 0–4, with an info string or text after it. */
const fenceLine = (pick: Pick): string =>
  `${pick(['', ' ', '   ', '    '])}${pick(['`', '~']).repeat(pick([3, 3, 4, 5, MAX_DELIMITER_RUN, LONG, LONG + 3]))}${pick(['', '', ' ts', ' a`b', ' ~x', ' x', ' \t', '  ', ' a b'])}`;

/** Lines that open no container, so every fence is a top-level one. */
const topLevelLine = (pick: Pick): string =>
  pick([() => fenceLine(pick), () => fenceLine(pick), () => `${'>'.repeat(pick([1, 12, 300]))} x`, () => '*a'.repeat(pick([10, 200])), () => '>>5', () => '', () => 'text'])();

/** Every kind of line, containers and HTML blocks included. */
const anyLine = (pick: Pick): string =>
  pick([
    () => topLevelLine(pick),
    () => `${pick(['- ', '1. ', '> '])}${fenceLine(pick)}`,
    () => `${'- '.repeat(pick([1, 300]))}x`,
    () => pick(['- a', '<div>', '<!--', '-->', '| a |', '|---|']),
    () => `${'*'.repeat(300)}x${'*'.repeat(300)}`,
    () => `  ${fenceLine(pick).trimStart()}`,
    () => `${pick(['- a', '10. a', '-\ta'])}\n${' '.repeat(pick([4, 5, 6, 8]))}${pick([`${'>'.repeat(300)} x`, `${'> '.repeat(300)}x`, '>>5', `${'- '.repeat(300)}x`, fenceLine(pick).trimStart()])}`,
    () => `${pick(['- ', '1. ', '\uFEFF'])}${fenceLine(pick).trimStart()}`,
    () => '*a'.repeat(pick([300, 3000])),
  ])();

const documents = (seed: number, line: (pick: Pick) => string, count: number): readonly string[] => {
  const next = random(seed);
  const pick = picker(next);
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(next() * 10) }, () => line(pick)).join('\n'));
};

const isBlank = (line: string): boolean => line.trim() === '';

/** 1-based lines the parser holds as the inside of fenced code (an opener's or closer's own line is not inside). */
const fencedContentLines = (markdown: string, tree: Root): ReadonlySet<number> => {
  const lines = markdown.split('\n');
  const inside = tree.children.flatMap((node) => {
    const start = node.position?.start.line ?? 0;
    const end = node.position?.end.line ?? 0;
    if (node.type !== 'code' || !/^ {0,3}(`{3,}|~{3,})/.test(lines[start - 1] ?? '')) return [];
    const content = node.value === '' ? (end > start && isBlank(lines[end - 1] ?? '') ? end - start : end - start - 1) : node.value.split('\n').length;
    return Array.from({ length: Math.max(0, content) }, (_v, i) => start + 1 + i);
  });
  return new Set(inside.filter((no) => !isBlank(lines[no - 1] ?? '')));
};

/** Blank lines are left out on both sides: nothing rewrites them, and the parser drops trailing ones of an open fence. */
const preParserCodeLines = (markdown: string): ReadonlySet<number> => {
  const lines = markdown.split('\n');
  return new Set(lineKinds(markdown).flatMap((kind, index) => (kind === 'code' && !isBlank(lines[index] ?? '') ? [index + 1] : [])));
};

const depthOf = (node: Nodes): number => ('children' in node ? 1 + Math.max(0, ...node.children.map((child: Nodes) => depthOf(child))) : 1);

describe('the pre-parser and the parser agree on fenced code', () => {
  it.each([1, 2, 3])('for top-level fences (seed %i)', (seed) => {
    for (const markdown of documents(seed, topLevelLine, 150)) {
      const prepared = prepareMarkdown(markdown);
      expect({ markdown, code: [...preParserCodeLines(markdown)] }).toEqual({ markdown, code: [...fencedContentLines(prepared, parse(prepared))] });
    }
  });
});

describe('whatever the parser makes of the fences, the prepared body stays within the caps', () => {
  /** root + 2 per container level (list + item) + paragraph + nested emphasis + slack, at the looser code caps; thousands without them. */
  const BOUND = 2 * FENCED_MAX_DEPTH + FENCED_MAX_RUN / 2 + 8;

  it.each([1, 2, 3, 4])('raw mdast depth (seed %i)', (seed) => {
    for (const markdown of documents(seed, anyLine, 100)) {
      expect({ markdown, depth: depthOf(parse(prepareMarkdown(markdown))) <= BOUND }).toEqual({ markdown, depth: true });
    }
  });

  /** emphasis / strong / delete nodes in the raw mdast: each costs the parser's delimiter resolution. */
  const emphasisOf = (node: Nodes): number =>
    (node.type === 'emphasis' || node.type === 'strong' || node.type === 'delete' ? 1 : 0) + ('children' in node ? node.children.reduce((sum: number, child: Nodes) => sum + emphasisOf(child), 0) : 0);

  it.each([1, 2, 3, 4])('raw mdast emphasis count (seed %i)', (seed) => {
    for (const markdown of documents(seed, anyLine, 60)) {
      expect({ markdown, within: emphasisOf(parse(prepareMarkdown(markdown))) <= MAX_DELIMITERS + FENCED_MAX_DELIMITERS }).toEqual({ markdown, within: true });
    }
  });

  it.each([
    ['a byte order mark before a fence', `\uFEFF\`\`\`\n\`\`\`\n${'*a'.repeat(9000)}`],
    ['a fence opened on a list marker line', `- \`\`\`\n  \`\`\`\n${'*a'.repeat(9000)}`],
    ['a fence in an HTML block', `<div>\n~~~\n\n${'*a'.repeat(9000)}`],
  ])('bounds the emphasis the parser resolves: %s', (_name, markdown) => {
    expect(emphasisOf(parse(prepareMarkdown(markdown)))).toBeLessThanOrEqual(MAX_DELIMITERS + FENCED_MAX_DELIMITERS);
  });

  it.each([
    ['a tilde fence longer than MAX_DELIMITER_RUN closed by a shorter one', ['~'.repeat(LONG), '~'.repeat(MAX_DELIMITER_RUN), '>'.repeat(19_000)]],
    ['a fence after the delimiter budget is spent', ['*a'.repeat(300), '~~~', '>'.repeat(19_000)]],
    ['a fence in a list item that ends on a dedent', ['- a', '  ~~~', '>'.repeat(19_000)]],
    ['a fence in an HTML block', ['<div>', '~~~', '', '*'.repeat(6000)]],
    ['quotes indented 4 under a list item', ['- a', `    ${'>'.repeat(19_000)} x`]],
    ['spaced quotes indented 4 under a numbered item', ['10. a', `    ${'> '.repeat(19_000)}x`]],
  ])('%s', (_name, lines) => {
    expect(depthOf(parse(prepareMarkdown(lines.join('\n'))))).toBeLessThanOrEqual(BOUND);
  });
});
