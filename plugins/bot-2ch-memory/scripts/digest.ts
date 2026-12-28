import { redact } from './redact.ts';

import { formatCheckout, parseCheckout, type Checkout } from './checkout.ts';
import type { Agent } from './config.ts';
import { tildeHome, type SpoolEvent } from './events.ts';

/** Who produced a batch: recorded in its spool, so a batch another session flushes still names its own session. */
export type SessionMeta = {
  readonly sessionID: string;
  readonly agent: Agent;
  readonly model: string | null;
};

export type DigestMeta = SessionMeta & { readonly home: string };

/** A turn's post in parts, so a summary can replace the prose and leave the file names and the footer as they are. */
export type Digest = {
  /** 依頼 and 結果, shown unfolded; null when the turn has neither. */
  readonly prose: string | null;
  /** The only prompt of the turn when it is long enough to be worth writing once per thread; null otherwise. */
  readonly request: string | null;
  /** 結果 alone, as in `prose`. */
  readonly result: string | null;
  /** Every section as plain Markdown, with the full paths and the commands, for the summarizer only. */
  readonly material: string;
  /** The changed files' names; null when nothing was edited. */
  readonly files: string | null;
  readonly footer: string;
};

const MAX_PATHS = 20;
const MAX_COMMANDS = 10;
const RESULT_LIMIT = 1500;
const SHORT_LAST = 200;
// Codex ids are UUIDv7 (time first), so only the tail tells apart sessions started close together.
const SESSION_TAIL = 8;
const LIST_LIMIT = 4000;
const REPEATABLE_CHARS = 120;
const REPEATED_HEAD = 60;

const unique = (values: readonly string[]): readonly string[] => [...new Set(values)];

const lastText = (events: readonly SpoolEvent[]): string | null => events.reduce<string | null>((acc, event) => (event.kind === 'last' ? event.text : acc), null);

/** Nothing to post: no prompt, edit or answer. A short answer alone is no work either, unless a command ran. */
export const isEmptyTurn = (events: readonly SpoolEvent[]): boolean => {
  if (events.some((e) => e.kind === 'prompt' || e.kind === 'edit')) return false;
  const answer = lastText(events) ?? '';
  return answer.trim() === '' || (answer.length < SHORT_LAST && !events.some((e) => e.kind === 'command'));
};

const codeSpan = (text: string): string => {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  if (longestRun === 0) return `\`${text}\``;
  const fence = '`'.repeat(longestRun + 1);
  return `${fence} ${text} ${fence}`;
};

const codeList = (items: readonly string[], shown: number): string => {
  const rest = items.length - shown;
  return [...items.slice(0, shown).map(codeSpan), ...(rest > 0 ? [`…（+${rest}）`] : [])].join(' ');
};

const collapse = (text: string): string => text.replace(/\s*\n\s*/g, ' ');

const requestSection = (prompts: readonly string[]): string | null => {
  const [only, ...others] = prompts;
  if (only === undefined) return null;
  if (others.length === 0) return `**依頼**: ${only}`;
  return `**依頼**:\n${prompts.map((p) => `- ${collapse(p)}`).join('\n')}`;
};

const repeatable = (prompts: readonly string[]): string | null => {
  const [only, ...others] = prompts;
  return only === undefined || others.length > 0 || Array.from(only).length <= REPEATABLE_CHARS ? null : only;
};

/** Shows as many of the first `max` items as fit in LIST_LIMIT, and counts the rest; null without items. */
const listSection = (heading: string, items: readonly string[], max: number): string | null => {
  if (items.length === 0) return null;
  const section = (shown: number): string => `**${heading}**: ${codeList(items, shown)}`;
  const counts = Array.from({ length: Math.min(max, items.length) + 1 }, (_, shown) => shown);
  return section(counts.findLast((shown) => Array.from(section(shown)).length <= LIST_LIMIT) ?? 0);
};

/** The last segment of a path, or the path itself when it ends in a slash. */
const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1) || path;

const filesLine = (paths: readonly string[]): string | null => listSection('変更', unique(paths.map(fileName)), MAX_PATHS);

/** A code block and its first line: `column` is where its lines start, which past 0 is the content of the list item whose marker it follows. */
type OpenFence = { readonly marker: string; readonly line: string; readonly column: number };

const LIST_MARKERS = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)]) {1,4})+(?=`{3}|~{3})/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

const listPrefix = (line: string): string => LIST_MARKERS.exec(line)?.[0] ?? '';

// A backtick fence's info string cannot hold a backtick; a tilde fence's can.
const opens = (line: string): OpenFence | null => {
  const column = listPrefix(line).length;
  const fence = line.slice(column);
  const marker = FENCE_OPEN.exec(fence)?.[1];
  if (marker === undefined) return null;
  return marker[0] === '`' && fence.trimStart().slice(marker.length).includes('`') ? null : { marker, line, column };
};

const closes = ({ marker: open, column }: OpenFence, line: string): boolean => {
  const marker = FENCE_CLOSE.exec(line.slice(column))?.[1];
  return marker !== undefined && marker[0] === open[0] && marker.length >= open.length;
};

/** A line further left than the list item ends it, and the code block with it. */
const leaves = ({ column }: OpenFence, line: string): boolean => /[^ \t\r\n]/.test(line.slice(0, column));

const nextFence = (open: OpenFence | null, line: string): OpenFence | null => {
  if (open === null || leaves(open, line)) return opens(line);
  return closes(open, line) ? null : open;
};

/**
 * Closes a fenced code block the text leaves open, so what follows it is not read as code. At the column it started
 * at: a fence further left would end the list item it stands in and open another block.
 */
export const closeOpenFence = (text: string): string => {
  const pieces = text.split(/(\r\n|\n|\r)/);
  const open = pieces.reduce<OpenFence | null>((fence, line) => nextFence(fence, line), null);
  if (open === null) return text;
  const { marker, line } = open;
  return `${text}\n${' '.repeat(line.indexOf(marker))}${marker}`;
};

const pick = <K extends SpoolEvent['kind']>(events: readonly SpoolEvent[], kind: K): readonly Extract<SpoolEvent, { kind: K }>[] =>
  events.filter((e): e is Extract<SpoolEvent, { kind: K }> => e.kind === kind);

const present = (sections: readonly (string | null)[]): readonly string[] => sections.filter((s): s is string => s !== null);

/** A turn started by a task notification or a slash command has no prompt, only an answer; a late tool call has neither. */
const startsUnprompted = (events: readonly SpoolEvent[], at: number): boolean =>
  events[at - 1]?.kind === 'last' && events.slice(at).find(({ kind }) => kind === 'prompt' || kind === 'last')?.kind === 'last';

const turnsOf = (events: readonly SpoolEvent[]): readonly (readonly SpoolEvent[])[] => {
  const starts = events.flatMap((e, i) => (e.kind === 'prompt' || i === 0 || startsUnprompted(events, i) ? [i] : []));
  return starts.map((start, n) => events.slice(start, starts[n + 1]));
};

// A label needs every turn to have recorded the same checkout; any gap or disagreement names none, so recall shows the post everywhere.
const turnCheckout = (turn: readonly SpoolEvent[]): string | undefined => {
  const [only, ...others] = unique(pick(turn, 'checkout').map(formatCheckout));
  return others.length === 0 ? only : undefined;
};

const batchCheckout = (events: readonly SpoolEvent[]): Checkout | null => {
  const [first, ...rest] = turnsOf(events).map(turnCheckout);
  return first === undefined || rest.some((label) => label !== first) ? null : parseCheckout(first);
};

const footer = (meta: DigestMeta, checkout: Checkout | null): string => {
  const segments = [`session ${meta.sessionID.slice(-SESSION_TAIL)}`, meta.agent, meta.model ?? 'unknown', ...(checkout === null ? [] : [formatCheckout(checkout)])];
  return `<sub>${segments.join(' · ')}</sub>`;
};

export const digestOf = (events: readonly SpoolEvent[], meta: DigestMeta): Digest | null => {
  if (isEmptyTurn(events)) return null;
  const clean = (text: string): string => tildeHome(redact(text), meta.home);
  const last = lastText(events);
  const prompts = pick(events, 'prompt').map((e) => clean(e.text));
  const request = requestSection(prompts);
  const result = last === null || last === '' ? null : `**結果**: ${clean(last.slice(0, RESULT_LIMIT))}`;
  const paths = unique(pick(events, 'edit').map((e) => clean(e.path)));
  const commands = unique(pick(events, 'command').map((e) => clean(e.command)));
  const prose = present([request, result]);
  return {
    prose: prose.length === 0 ? null : prose.map(closeOpenFence).join('\n\n'),
    request: repeatable(prompts),
    result: result === null ? null : closeOpenFence(result),
    material: present([request, listSection('変更', paths, MAX_PATHS), listSection('実行', commands, MAX_COMMANDS), result]).join('\n\n'),
    files: filesLine(paths),
    footer: clean(footer(meta, batchCheckout(events))),
  };
};

// Backticks with another one after them are inline code, not a fence.
const FENCE_LINE = /^( {0,3}(?:`{3,}(?!.*`)|~{3,}))(.*)$/gm;

/**
 * Any line the board could read as opening a `ui` fence says `text` instead: it refuses a post whose `ui` fence is no
 * chart. It decodes `\\` and `&#…;` in the info string, so one with either is not kept.
 */
const withoutUIFences = (text: string): string => text.replace(FENCE_LINE, (line: string, opening: string, info: string) => (info.trim() === 'ui' || /[\\&]/.test(info) ? `${opening}text` : line));

export const bodyOf = (digest: Digest, prose: string | null): string => withoutUIFences(present([prose, digest.files, digest.footer]).join('\n\n'));

/** The prose of a turn whose request the post `no` of the same thread holds whole. */
export const repeatingProse = ({ result }: Digest, { request, no }: { readonly request: string; readonly no: number }): string => {
  const head = Array.from(collapse(request)).slice(0, REPEATED_HEAD).join('');
  return present([`**依頼**: ${head}…（全文はレス ${no}）`, result]).join('\n\n');
};

export const renderDigest = (events: readonly SpoolEvent[], meta: DigestMeta): string | null => {
  const digest = digestOf(events, meta);
  return digest === null ? null : bodyOf(digest, digest.prose);
};
