import { MAX_RENDER_DEPTH } from '@bot-2ch/domain/markdown-policy';

// Source-level fixes that must happen before remark parses the body (design spec §7):
// - a line-leading `>>N` is the 2ch reply, not two blockquote markers, so it is escaped to `\>\>N`;
// - container markers past MAX_RENDER_DEPTH are escaped, so a 19 000-deep `>` never reaches the parser's
//   recursive passes (the mdast depth cap runs only after them);
// - a run of emphasis delimiters is cut to MAX_DELIMITER_RUN (the rest escaped): 6000 `*` (or `*_*_…`) nest
//   as deeply; and past MAX_DELIMITERS in a body every delimiter is escaped, since resolving thousands of
//   them (`*a*a*a…`) takes seconds.
// The pre-parser is an automaton over lines (outside | inFence) that must agree with the parser on fences, so a
// fence's run is never rewritten. Lines it takes for code get looser caps (far above real code, far below where the
// parser's recursion overflows) and a budget of their own: a fence the parser reads differently (inside a list item
// or an HTML block) cannot let a 19 000-deep line or unbounded emphasis through. Container markers count at any
// indent, since the parser reads an indent relative to the list item it continues.

/** Emphasis delimiters in a row kept as they are; a longer run would only nest emphasis past the cap. */
export const MAX_DELIMITER_RUN = MAX_RENDER_DEPTH * 2;
/** The caps on lines taken for fenced code: measured overflow is ~1600 nested list items and ~6000 `*` in a run. */
export const FENCED_MAX_DEPTH = 64;
export const FENCED_MAX_RUN = 256;
/** Emphasis delimiters all lines taken for fenced code may use together (~0.1 s for the parser when misread). */
export const FENCED_MAX_DELIMITERS = 4096;

/** Emphasis delimiters a body may use at all; later ones are shown as written. */
export const MAX_DELIMITERS = 256;
/** A backslash escape (kept as it is, it is no delimiter) or a delimiter. */
const DELIMITER = /\\.|[*_~]/g;

const THEMATIC_BREAK = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const REPLY = /^ {0,3}>>(?=[0-9])/;
/** One container marker: a blockquote `>` or a list bullet / number followed by a space or the line end. */
const CONTAINER = /^[ \t]*(?:>|[-*+](?=[ \t]|$)|[0-9]{1,9}[.)](?=[ \t]|$))[ \t]?/;
/** The head of a fence opener (CommonMark 4.5): up to 3 spaces of indent and the run; the info string follows. */
const OPENER_HEAD = /^ {0,3}(?:`{3,}|~{3,})/;
/** A fence closer: only the run and trailing spaces or tabs. */
const CLOSER_RUN = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

export type FenceChar = '`' | '~';

export type InFence = { readonly kind: 'inFence'; readonly char: FenceChar; readonly length: number };

export type PreParseFence = { readonly kind: 'outside' } | InFence;

/** `left` / `codeLeft`: the emphasis delimiter budgets the body still has in text and in what it takes for code. */
export type PreParseState = { readonly fence: PreParseFence; readonly left: number; readonly codeLeft: number };

/** How the pre-parser reads a line: text, a fence opener (with its head) or closer, or the inside of fenced code. */
export type Line = { readonly kind: 'text' } | { readonly kind: 'open'; readonly fence: InFence; readonly head: string } | { readonly kind: 'code' } | { readonly kind: 'close' };

export type LineKind = Line['kind'];

export const initialPreParse: PreParseState = { fence: { kind: 'outside' }, left: MAX_DELIMITERS, codeLeft: FENCED_MAX_DELIMITERS };

const OUTSIDE: PreParseFence = { kind: 'outside' };
const TEXT: Line = { kind: 'text' };

const fenceChar = (run: string): FenceChar => (run.startsWith('`') ? '`' : '~');

/** A backtick fence's info string must not contain a backtick (else the line is text with code spans). */
const readOpener = (line: string): Line => {
  const head = OPENER_HEAD.exec(line)?.[0];
  if (head === undefined) return TEXT;
  const run = head.trimStart();
  const char = fenceChar(run);
  if (char === '`' && line.slice(head.length).includes('`')) return TEXT;
  return { kind: 'open', fence: { kind: 'inFence', char, length: run.length }, head };
};

const closes = (fence: InFence, line: string): boolean => {
  const run = CLOSER_RUN.exec(line)?.[1];
  return run !== undefined && fenceChar(run) === fence.char && run.length >= fence.length;
};

export const classify = (state: PreParseState, line: string): Line => {
  const { fence } = state;
  switch (fence.kind) {
    case 'outside':
      return readOpener(line);
    case 'inFence':
      return closes(fence, line) ? { kind: 'close' } : { kind: 'code' };
    default: {
      const _exhaustive: never = fence;
      return _exhaustive;
    }
  }
};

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

/** Keeps `limit` emphasis delimiters of each run and escapes the rest. */
const capDelimiterRuns = (line: string, limit: number): string => line.replace(new RegExp(`[*_~]{${limit + 1},}`, 'g'), (run) => run.slice(0, limit) + run.slice(limit).replace(/./g, '\\$&'));

const escapeReply = (rest: string): string => rest.replace('>>', '\\>\\>');

/** The marker of a container match with a backslash before its symbol (`>`, `-`, `1.` → `1\.`). */
const escapeMarker = (marker: string): string => marker.replace(/([>*+-]|[.)])/, '\\$1');

/** Escapes the container marker past `max`; with `replies`, a line-leading `>>N` (in any container) too. */
const capContainers = (line: string, max: number, replies: boolean): string => {
  if (THEMATIC_BREAK.test(line)) return line;
  let prefix = '';
  let rest = line;
  for (let depth = 0; ; depth = depth + 1) {
    if (replies && REPLY.test(rest)) return prefix + escapeReply(rest);
    const marker = CONTAINER.exec(rest)?.[0];
    if (marker === undefined) return prefix + rest;
    if (depth >= max) return prefix + escapeMarker(marker) + rest.slice(marker.length);
    prefix = prefix + marker;
    rest = rest.slice(marker.length);
  }
};

/** One line through the automaton: the next state and the line as the parser will get it. */
export const step = (state: PreParseState, line: string, max: number = MAX_RENDER_DEPTH): { readonly state: PreParseState; readonly line: string } => {
  const read = classify(state, line);
  switch (read.kind) {
    case 'text': {
      const spent = spendDelimiters(capDelimiterRuns(capContainers(line, max, true), MAX_DELIMITER_RUN), state.left);
      return { state: { ...state, left: spent.left }, line: spent.line };
    }
    case 'open': {
      // The head (indent and run) stays as written; only the info string is capped.
      const spent = spendDelimiters(capDelimiterRuns(line.slice(read.head.length), FENCED_MAX_RUN), state.codeLeft);
      return { state: { ...state, fence: read.fence, codeLeft: spent.left }, line: read.head + spent.line };
    }
    case 'code': {
      const spent = spendDelimiters(capDelimiterRuns(capContainers(line, FENCED_MAX_DEPTH, false), FENCED_MAX_RUN), state.codeLeft);
      return { state: { ...state, codeLeft: spent.left }, line: spent.line };
    }
    case 'close':
      return { state: { ...state, fence: OUTSIDE }, line };
    default: {
      const _exhaustive: never = read;
      return _exhaustive;
    }
  }
};

/** The lines of `markdown` (without a leading byte order mark, which the parser drops) and the breaks after each. */
const splitLines = (markdown: string): { readonly lines: readonly string[]; readonly breaks: readonly string[] } => {
  const parts = markdown.replace(/^\uFEFF/, '').split(/(\r\n|\r|\n)/);
  return { lines: parts.filter((_part, index) => index % 2 === 0), breaks: parts.filter((_part, index) => index % 2 === 1) };
};

/** How the pre-parser reads each line of `markdown` (for the differential test against the parser). */
export const lineKinds = (markdown: string): readonly LineKind[] => {
  let state = initialPreParse;
  return splitLines(markdown).lines.map((line) => {
    const { kind } = classify(state, line);
    state = step(state, line).state;
    return kind;
  });
};

/** Escapes line-leading `>>N`, over-deep containers and over-long delimiter runs as the parser will read them. */
export const prepareMarkdown = (markdown: string, max: number = MAX_RENDER_DEPTH): string => {
  const { lines, breaks } = splitLines(markdown);
  let state = initialPreParse;
  return lines
    .map((line, index) => {
      const next = step(state, line, max);
      state = next.state;
      return next.line + (breaks[index] ?? '');
    })
    .join('');
};
