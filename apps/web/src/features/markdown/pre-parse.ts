import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';

// Source-level fixes that must happen before remark parses the body (design spec §7):
// - a line-leading `>>N` is the 2ch reply, not two blockquote markers, so it is escaped to `\>\>N`;
// - container markers past MAX_RENDER_DEPTH are escaped, so a 19 000-deep `>` never reaches the parser's
//   recursive passes (the mdast depth cap runs only after them);
// - a run of emphasis delimiters is cut to MAX_DELIMITER_RUN (the rest escaped): 6000 `*` (or `*_*_…`) nest
//   as deeply; and past MAX_DELIMITERS in a body every delimiter is escaped, since resolving thousands of
//   them (`*a*a*a…`) takes seconds.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const REPLY = /^ {0,3}>>(?=[0-9])/;
/** One container marker: a blockquote `>` or a list bullet / number followed by a space or the line end. */
const CONTAINER = /^ {0,3}(?:>|[-*+](?=[ \t]|$)|[0-9]{1,9}[.)](?=[ \t]|$))[ \t]?/;

/** Emphasis delimiters in a row kept as they are; a longer run would only nest emphasis past the cap. */
export const MAX_DELIMITER_RUN = MAX_RENDER_DEPTH * 2;
const DELIMITER_RUN = new RegExp(`[*_~]{${MAX_DELIMITER_RUN + 1},}`, 'g');

/** Emphasis delimiters a body may use at all; later ones are shown as written. */
export const MAX_DELIMITERS = 256;
/** A backslash escape (kept as it is, it is no delimiter) or a delimiter. */
const DELIMITER = /\\.|[*_~]/g;

/** Escapes the delimiters of `line` past the `left` the body still has; returns the line and what is left. */
const spendDelimiters = (line: string, left: number): { readonly line: string; readonly left: number } => {
  let budget = left;
  const spent = line.replace(DELIMITER, (char) => {
    if (char.length > 1) return char;
    if (budget > 0) {
      budget = budget - 1;
      return char;
    }
    return `\\${char}`;
  });
  return { line: spent, left: budget };
};

const capDelimiterRuns = (line: string): string => line.replace(DELIMITER_RUN, (run) => run.slice(0, MAX_DELIMITER_RUN) + run.slice(MAX_DELIMITER_RUN).replace(/./g, '\\$&'));

type Fence = { readonly char: string; readonly length: number };

const escapeReply = (rest: string): string => rest.replace('>>', '\\>\\>');

/** The marker of a container match with a backslash before its symbol (`>`, `-`, `1.` → `1\.`). */
const escapeMarker = (marker: string): string => marker.replace(/([>*+-]|[.)])/, '\\$1');

const prepareLine = (line: string, max: number): string => {
  if (THEMATIC_BREAK.test(line)) return line;
  let prefix = '';
  let rest = line;
  for (let depth = 0; ; depth = depth + 1) {
    if (REPLY.test(rest)) return prefix + escapeReply(rest);
    const marker = CONTAINER.exec(rest)?.[0];
    if (marker === undefined) return prefix + rest;
    if (depth >= max) return prefix + escapeMarker(marker) + rest.slice(marker.length);
    prefix = prefix + marker;
    rest = rest.slice(marker.length);
  }
};

const fenceOf = (line: string): Fence | undefined => {
  const run = FENCE.exec(line)?.[1];
  return run === undefined ? undefined : { char: run.charAt(0), length: run.length };
};

const closes = (open: Fence, line: string): boolean => {
  const fence = fenceOf(line);
  return fence !== undefined && fence.char === open.char && fence.length >= open.length;
};

/** Escapes line-leading `>>N` and over-deep container markers outside fenced code. */
export const prepareMarkdown = (markdown: string, max: number = MAX_RENDER_DEPTH): string => {
  let open: Fence | undefined;
  let left = MAX_DELIMITERS;
  const lines = markdown.split('\n').map((line) => {
    if (open !== undefined) {
      if (closes(open, line)) open = undefined;
      return line;
    }
    // A fence line itself is never a reply or a container, so it goes through prepareLine unchanged.
    open = fenceOf(line);
    const spent = spendDelimiters(capDelimiterRuns(prepareLine(line, max)), left);
    left = spent.left;
    return spent.line;
  });
  return lines.join('\n');
};
