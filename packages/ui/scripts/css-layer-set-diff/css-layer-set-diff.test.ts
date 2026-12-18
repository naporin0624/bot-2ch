// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { diffLayerSets, findOrderFlips } from './index';

const css = (utilities: readonly string[]): string =>
  ['@layer reset, base, tokens, recipes, utilities;', '', '@layer base{', '  html {', '    color: red;', '}', '}', '@layer utilities{', utilities.join('\n\n'), '}', ''].join('\n');

const canonical = (rule: string): string =>
  rule
    .split('\n')
    .map((line) => line.trim())
    .join('\n');

const P2 = '  .p_2 {\n    padding: var(--spacing-2);\n}';
const P4 = '  .p_4 {\n    padding: var(--spacing-4);\n}';
const P4_WRONG = '  .p_4 {\n    padding: var(--spacing-2);\n}';
const PX4 = '  .px_4 {\n    padding-inline: var(--spacing-4);\n}';

describe('diffLayerSets', () => {
  it('accepts the same rules in another order inside a layer', () => {
    expect(diffLayerSets(css([P2, P4]), css([P4, P2]))).toEqual([]);
  });

  it('reports a rule missing from a layer', () => {
    expect(diffLayerSets(css([P2, P4]), css([P2]))).toEqual([{ layer: 'utilities', onlyInBase: [canonical(P4)], onlyInHead: [] }]);
  });

  it('reports a rule added to a layer', () => {
    expect(diffLayerSets(css([P2]), css([P2, PX4]))).toEqual([{ layer: 'utilities', onlyInBase: [], onlyInHead: [canonical(PX4)] }]);
  });

  it('keeps a declaration with its selector', () => {
    expect(diffLayerSets(css([P2, P4]), css([P2, P4_WRONG]))).toEqual([{ layer: 'utilities', onlyInBase: [canonical(P4)], onlyInHead: [canonical(P4_WRONG)] }]);
  });

  it('counts duplicates', () => {
    expect(diffLayerSets(css([P2, P2]), css([P2]))).toEqual([{ layer: 'utilities', onlyInBase: [canonical(P2)], onlyInHead: [] }]);
  });

  it('does not let a rule move between layers', () => {
    const moved = css([P2]).replace('  html {\n    color: red;\n}', `  html {\n    color: red;\n}\n\n${P4}`);
    expect(diffLayerSets(css([P2, P4]), moved)).toEqual([
      { layer: 'base', onlyInBase: [], onlyInHead: [canonical(P4)] },
      { layer: 'utilities', onlyInBase: [canonical(P4)], onlyInHead: [] },
    ]);
  });
});

const keyframe = (name: string, from: string, to: string): string => [`  @keyframes ${name} {`, '    from {', `      ${from};`, '}', '', `    to {\n      ${to};\n}`, '}'].join('\n');

const tokensLayer = (blocks: readonly string[]): string => ['@layer tokens{', blocks.join('\n\n'), '}', ''].join('\n');

const SPIN = 'transform: rotate(360deg)';
const PING = 'transform: scale(2)';

describe('diffLayerSets with nested at-rules', () => {
  it('keeps each @keyframes whole when a stop moves to another one', () => {
    const base = tokensLayer([keyframe('spin', 'opacity: 0', SPIN), keyframe('ping', 'opacity: 1', PING)]);
    const head = tokensLayer([keyframe('spin', 'opacity: 0', PING), keyframe('ping', 'opacity: 1', SPIN)]);
    expect(diffLayerSets(base, head)).not.toEqual([]);
  });

  it('accepts the same @keyframes in another order', () => {
    const spin = keyframe('spin', 'opacity: 0', SPIN);
    const ping = keyframe('ping', 'opacity: 1', PING);
    expect(diffLayerSets(tokensLayer([spin, ping]), tokensLayer([ping, spin]))).toEqual([]);
  });
});

const SELECTED = '  .selected\\:bg_red:is([data-selected]) {\n    background: red;\n}';
const DISABLED = '  .disabled\\:bg_gray:is([data-disabled]) {\n    background: gray;\n}';
const HOVER_A = '  .hover\\:bg_a:is(:hover, [data-hover]) {\n    background: var(--colors-a);\n}';
const HOVER_B = '  .hover\\:bg_b:is(:hover, [data-hover]) {\n    background: var(--colors-b);\n}';
const SELECTED_COLOR = '  .selected\\:c_red:is([data-selected]) {\n    color: red;\n}';

describe('findOrderFlips', () => {
  it('fails when two conditions on one property swap their cascade order', () => {
    expect(findOrderFlips(css([SELECTED, DISABLED]), css([DISABLED, SELECTED]))).toEqual([
      { layer: 'utilities', property: 'background', first: '.selected\\:bg_red:is([data-selected])', second: '.disabled\\:bg_gray:is([data-disabled])' },
    ]);
  });

  it('ignores a swap under the same condition', () => {
    expect(findOrderFlips(css([HOVER_A, HOVER_B]), css([HOVER_B, HOVER_A]))).toEqual([]);
  });

  it('ignores a swap of unconditional rules', () => {
    expect(findOrderFlips(css([P2, P4]), css([P4, P2]))).toEqual([]);
  });

  it('ignores a swap of conditional rules on different properties', () => {
    expect(findOrderFlips(css([SELECTED_COLOR, DISABLED]), css([DISABLED, SELECTED_COLOR]))).toEqual([]);
  });

  it('sees a flip hidden in a selector list that Panda regrouped', () => {
    const GROUPED = '  .pressed\\:bg_red[aria-pressed],.selected\\:bg_red[data-selected] {\n    background: red;\n}';
    const PRESSED = '  .pressed\\:bg_red[aria-pressed] {\n    background: red;\n}';
    const SELECTED_ALONE = '  .selected\\:bg_red[data-selected] {\n    background: red;\n}';
    const HOVERED = '  .hovered\\:bg_gray[data-hovered] {\n    background: gray;\n}';
    expect(findOrderFlips(css([GROUPED, HOVERED]), css([PRESSED, HOVERED, SELECTED_ALONE]))).toEqual([
      { layer: 'utilities', property: 'background', first: '.selected\\:bg_red[data-selected]', second: '.hovered\\:bg_gray[data-hovered]' },
    ]);
  });

  it('keeps a comma inside :is() as one selector', () => {
    expect(findOrderFlips(css([HOVER_A, DISABLED]), css([DISABLED, HOVER_A]))).toEqual([
      { layer: 'utilities', property: 'background', first: '.hover\\:bg_a:is(:hover, [data-hover])', second: '.disabled\\:bg_gray:is([data-disabled])' },
    ]);
  });

  it('keeps nested parentheses in one selector of a list', () => {
    const NESTED = '  .x:is(:not(a), b),.y {\n    color: red;\n}';
    expect(findOrderFlips(css([NESTED, SELECTED_COLOR]), css([SELECTED_COLOR, NESTED])).map((flip) => flip.first)).toEqual(['.x:is(:not(a), b)']);
  });

  it('sees a conditional rule inside @media', () => {
    const MEDIA_SELECTED = `  @media (min-width: 40em) {\n  ${SELECTED.trim()}\n}`;
    expect(findOrderFlips(css([MEDIA_SELECTED, DISABLED]), css([DISABLED, MEDIA_SELECTED]))).toHaveLength(1);
  });
});
