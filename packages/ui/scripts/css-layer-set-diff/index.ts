import { hasNestedBlocks, splitTopLevel, type CssNode } from './parse-css';

export type LayerDiff = {
  readonly layer: string;
  readonly onlyInBase: readonly string[];
  readonly onlyInHead: readonly string[];
};

export type OrderFlip = {
  readonly layer: string;
  readonly property: string;
  readonly first: string;
  readonly second: string;
};

type Leaf = { readonly key: string; readonly selector: string; readonly condition: string; readonly properties: readonly string[] };

const TOP = '(top level)';
const LAYER_PRELUDE = /^@layer\s+([\w-]+)$/;
const UTILITY_CLASS = /\.((?:\\.|[\w-])+)/;
const PROPERTY = /(?:^|;)\s*(-{0,2}[a-zA-Z][\w-]*)\s*:/g;

const declarationsOf = (body: string): string =>
  body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join('\n');

const canonical = (node: CssNode): string => {
  if (node.kind === 'statement') return node.text;
  const inner = hasNestedBlocks(node.body) ? splitTopLevel(node.body).map(canonical).join('\n') : declarationsOf(node.body);
  return `${node.prelude} {\n${inner}\n}`;
};

const layersOf = (css: string): ReadonlyMap<string, readonly CssNode[]> =>
  splitTopLevel(css).reduce((layers, node) => {
    const layer = node.kind === 'block' ? (LAYER_PRELUDE.exec(node.prelude)?.[1] ?? TOP) : TOP;
    const children = layer === TOP || node.kind === 'statement' ? [node] : splitTopLevel(node.body);
    return new Map([...layers, [layer, [...(layers.get(layer) ?? []), ...children]]]);
  }, new Map<string, readonly CssNode[]>());

const countsOf = (blocks: readonly string[]): ReadonlyMap<string, number> => blocks.reduce((counts, block) => new Map([...counts, [block, (counts.get(block) ?? 0) + 1]]), new Map<string, number>());

const surplus = (from: ReadonlyMap<string, number>, against: ReadonlyMap<string, number>): readonly string[] =>
  [...from].flatMap(([block, count]) => Array.from({ length: Math.max(0, count - (against.get(block) ?? 0)) }, () => block));

const layerNames = (base: ReadonlyMap<string, unknown>, head: ReadonlyMap<string, unknown>): readonly string[] => [...new Set([...base.keys(), ...head.keys()])];

// Each layer must hold the same rules (an at-rule counts as one rule with everything inside it), in any order.
export const diffLayerSets = (baseCss: string, headCss: string): readonly LayerDiff[] => {
  const base = layersOf(baseCss);
  const head = layersOf(headCss);
  return layerNames(base, head)
    .map((layer) => {
      const baseCounts = countsOf((base.get(layer) ?? []).map(canonical));
      const headCounts = countsOf((head.get(layer) ?? []).map(canonical));
      return { layer, onlyInBase: surplus(baseCounts, headCounts), onlyInHead: surplus(headCounts, baseCounts) };
    })
    .filter((diff) => diff.onlyInBase.length > 0 || diff.onlyInHead.length > 0);
};

// The condition is everything around the utility class: wrapping at-rules plus the selector with the class as `&`.
const conditionOf = (atRules: readonly string[], selector: string): string => {
  const className = UTILITY_CLASS.exec(selector)?.[0];
  const nested = className === undefined ? selector : selector.split(className).join('&');
  return [...atRules, nested].join(' ');
};

type SelectorScan = { readonly depth: number; readonly escaped: boolean; readonly current: string; readonly selectors: readonly string[] };

const depthChange = (char: string): number => {
  switch (char) {
    case '(':
    case '[':
      return 1;
    case ')':
    case ']':
      return -1;
    default:
      return 0;
  }
};

const scanSelectorChar = (scan: SelectorScan, char: string): SelectorScan => {
  if (scan.escaped) return { ...scan, escaped: false, current: scan.current + char };
  if (char === '\\') return { ...scan, escaped: true, current: scan.current + char };
  if (char === ',' && scan.depth === 0) return { ...scan, current: '', selectors: [...scan.selectors, scan.current] };
  return { ...scan, depth: scan.depth + depthChange(char), current: scan.current + char };
};

// Splits only on commas outside every `()` / `[]`, nested or not, and not escaped in a class name.
const selectorsOf = (prelude: string): readonly string[] => {
  const scan = Array.from(prelude).reduce(scanSelectorChar, { depth: 0, escaped: false, current: '', selectors: [] });
  return [...scan.selectors, scan.current].map((selector) => selector.trim()).filter((selector) => selector !== '');
};

// A rule with a selector list becomes one leaf per selector, so a flip survives Panda regrouping the list.
const leavesOf = (nodes: readonly CssNode[], atRules: readonly string[]): readonly Leaf[] =>
  nodes.flatMap((node): readonly Leaf[] => {
    if (node.kind === 'statement' || node.prelude.startsWith('@keyframes')) return [];
    if (node.prelude.startsWith('@')) return hasNestedBlocks(node.body) ? leavesOf(splitTopLevel(node.body), [...atRules, node.prelude]) : [];
    const properties = [...node.body.matchAll(PROPERTY)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
    return selectorsOf(node.prelude).map((selector) => ({
      key: [...atRules, selector, declarationsOf(node.body)].join('\n'),
      selector: [...atRules, selector].join(' '),
      condition: conditionOf(atRules, selector),
      properties,
    }));
  });

const sharedProperty = (a: Leaf, b: Leaf): string | undefined => a.properties.find((property) => b.properties.includes(property));

const flipsIn = (layer: string, base: readonly Leaf[], headPosition: ReadonlyMap<string, number>): readonly OrderFlip[] =>
  base.flatMap((first, i) =>
    base.slice(i + 1).flatMap((second): readonly OrderFlip[] => {
      const property = sharedProperty(first, second);
      if (property === undefined || first.condition === second.condition) return [];
      const [from, to] = [headPosition.get(first.key), headPosition.get(second.key)];
      if (from === undefined || to === undefined || from < to) return [];
      return [{ layer, property, first: first.selector, second: second.selector }];
    }),
  );

// Panda keeps insertion order between conditional rules with equal sort keys, and those have equal specificity.
// A pair on one property under different conditions can both match one element, so its order must not change.
export const findOrderFlips = (baseCss: string, headCss: string): readonly OrderFlip[] => {
  const base = layersOf(baseCss);
  const head = layersOf(headCss);
  return layerNames(base, head).flatMap((layer) => {
    const conditional = leavesOf(base.get(layer) ?? [], []).filter((leaf) => leaf.condition !== '&');
    const headLeaves = leavesOf(head.get(layer) ?? [], []);
    const headPosition = new Map([...headLeaves.entries()].reverse().map(([position, leaf]) => [leaf.key, position]));
    return flipsIn(layer, conditional, headPosition);
  });
};
