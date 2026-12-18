// Usage: tsx packages/ui/scripts/css-layer-set-diff.mts <base.css> <head.css>
// Exits 0 when every @layer of the two `panda cssgen` outputs holds the same rules and no
// pair of conditional rules on one property changed its cascade order.
import { readFileSync } from 'node:fs';
import { diffLayerSets, findOrderFlips, type LayerDiff, type OrderFlip } from './css-layer-set-diff/index';

const formatDiff = ({ layer, onlyInBase, onlyInHead }: LayerDiff): string =>
  [`@layer ${layer}: ${onlyInBase.length} only in base, ${onlyInHead.length} only in head`, ...onlyInBase.map((block) => `- ${block}`), ...onlyInHead.map((block) => `+ ${block}`)].join('\n');

const formatFlip = ({ layer, property, first, second }: OrderFlip): string => `@layer ${layer}: \`${property}\` order flipped, base has ${first} before ${second}`;

const [basePath, headPath] = process.argv.slice(2);
if (basePath === undefined || headPath === undefined) {
  process.stderr.write('usage: css-layer-set-diff.mts <base.css> <head.css>\n');
  process.exit(2);
}

const baseCss = readFileSync(basePath, 'utf8');
const headCss = readFileSync(headPath, 'utf8');
const report = [...diffLayerSets(baseCss, headCss).map(formatDiff), ...findOrderFlips(baseCss, headCss).map(formatFlip)];
if (report.length > 0) {
  process.stderr.write(`${report.join('\n\n')}\n`);
  process.exit(1);
}
process.stdout.write('CSS-LAYER-SETS-IDENTICAL\n');
