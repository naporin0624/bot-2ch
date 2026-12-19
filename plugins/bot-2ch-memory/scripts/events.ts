import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

import { redact } from './redact.ts';
import { fromThrowable } from './result.ts';
import { fieldOf } from './values.ts';

/** Where the session runs: the git root that edit paths are made relative to, and the home directory written as ~. */
export type Place = { readonly root: string; readonly home: string };

export type HookInput = {
  readonly hook_event_name: string;
  readonly session_id: string;
  readonly cwd: string;
  readonly prompt?: string;
  readonly tool_name?: string;
  readonly tool_input?: unknown;
  readonly last_assistant_message?: string;
  readonly source?: string;
  readonly model?: string;
};

export type SpoolEvent =
  | { readonly kind: 'prompt'; readonly text: string }
  | { readonly kind: 'edit'; readonly path: string }
  | { readonly kind: 'command'; readonly command: string }
  | { readonly kind: 'tool'; readonly name: string }
  | { readonly kind: 'last'; readonly text: string };

const PROMPT_LIMIT = 500;
const COMMAND_LIMIT = 200;
const LAST_LIMIT = 1500;
const CAP_FACTOR = 4;
const FILE_EDIT_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'shell', 'exec_command']);
const PATCH_PATH = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm;

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const optional = <K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> => {
  const entries: Partial<Record<K, string>> = {};
  return value === undefined ? entries : { ...entries, [key]: value };
};

const truncate = (text: string, limit: number): string => {
  const cut = text.slice(0, limit);
  const last = cut.charCodeAt(cut.length - 1);
  return cut.length === limit && last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
};

const lastWhitespace = (text: string): number => Math.max(text.lastIndexOf(' '), text.lastIndexOf('\n'), text.lastIndexOf('\t'), text.lastIndexOf('\r'));

// Tokens hold no whitespace, so cutting at whitespace never splits one; no whitespace means drop it all.
const capForRedaction = (text: string, limit: number): string => {
  const cap = limit * CAP_FACTOR;
  return text.length <= cap ? text : text.slice(0, Math.max(lastWhitespace(text.slice(0, cap)), 0));
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The home directory without trailing slashes; null for / or nothing, which no text is rewritten for. */
const homeDirOf = (home: string): string | null => {
  const trimmed = home.replace(/\/+$/, '');
  return trimmed === '' ? null : trimmed;
};

/** Best effort: the home directory as ~ wherever it is a whole path prefix. */
export const tildeHome = (text: string, home: string): string => {
  const dir = homeDirOf(home);
  return dir === null ? text : text.replace(new RegExp(`${escapeRegExp(dir)}(?![A-Za-z0-9._-])`, 'g'), '~');
};

const redactedHead = (text: string, limit: number, place: Place): string => truncate(redact(capForRedaction(tildeHome(text, place.home), limit)), limit);

const within = (base: string, path: string): string | null => {
  const rel = relative(base, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : null;
};

// A path the agent wrote through a symlink still names a file under the real root git reported; a new file has only a real parent.
const realPath = (path: string): string => {
  const real = fromThrowable(() => realpathSync(path), String);
  if (real.ok) return real.value;
  const parent = fromThrowable(() => realpathSync(dirname(path)), String);
  return parent.ok ? join(parent.value, basename(path)) : path;
};

/** An edit path as the board shows it: relative to the root, ~/… under home, else only its name. */
export const displayPath = (path: string, place: Place): string => {
  if (!isAbsolute(path)) return path;
  const inRoot = within(place.root, path) ?? within(place.root, realPath(path));
  if (inRoot !== null) return inRoot;
  const home = homeDirOf(place.home);
  const inHome = home === null ? null : within(home, path);
  return inHome === null ? `…/${basename(path)}` : `~/${inHome}`;
};

export const parseHookInput = (raw: string): HookInput | null => {
  const parsed = fromThrowable(
    () => JSON.parse(raw) as unknown,
    () => null,
  );
  if (!parsed.ok) return null;
  const { value } = parsed;
  const hook = str(fieldOf(value, 'hook_event_name'));
  const session = str(fieldOf(value, 'session_id'));
  const cwd = str(fieldOf(value, 'cwd'));
  if (hook === undefined || session === undefined || cwd === undefined) return null;
  return {
    hook_event_name: hook,
    session_id: session,
    cwd,
    ...optional('prompt', str(fieldOf(value, 'prompt'))),
    ...optional('tool_name', str(fieldOf(value, 'tool_name'))),
    ...(fieldOf(value, 'tool_input') === undefined ? {} : { tool_input: fieldOf(value, 'tool_input') }),
    ...optional('last_assistant_message', str(fieldOf(value, 'last_assistant_message'))),
    ...optional('source', str(fieldOf(value, 'source'))),
    ...optional('model', str(fieldOf(value, 'model'))),
  };
};

const nonEmpty = (text: string | undefined): string | undefined => (text === undefined || text === '' ? undefined : text);

const commandText = (toolInput: unknown): string | undefined => {
  const command = fieldOf(toolInput, 'command');
  if (Array.isArray(command)) return command.every((part) => typeof part === 'string') ? command.join(' ') : undefined;
  return nonEmpty(str(command));
};

const patchText = (toolInput: unknown): string | undefined => str(toolInput) ?? str(fieldOf(toolInput, 'input')) ?? str(fieldOf(toolInput, 'patch')) ?? str(fieldOf(toolInput, 'command'));

const patchPaths = (toolInput: unknown): readonly string[] => {
  const paths = Array.from((patchText(toolInput) ?? '').matchAll(PATCH_PATH), (match) => match.slice(1).join('').trim());
  return [...new Set(paths.filter((path) => path !== ''))];
};

const toEdits = (paths: readonly string[], name: string, place: Place): readonly SpoolEvent[] =>
  paths.length === 0 ? [{ kind: 'tool', name }] : paths.map((path): SpoolEvent => ({ kind: 'edit', path: displayPath(path, place) }));

const toolEventsFor = (name: string, toolInput: unknown, place: Place): readonly SpoolEvent[] => {
  if (FILE_EDIT_TOOLS.has(name)) {
    const path = nonEmpty(str(fieldOf(toolInput, 'file_path')) ?? str(fieldOf(toolInput, 'notebook_path')));
    return toEdits(path === undefined ? [] : [path], name, place);
  }
  if (name === 'apply_patch') return toEdits(patchPaths(toolInput), name, place);
  if (SHELL_TOOLS.has(name)) {
    const command = commandText(toolInput);
    const head = command === undefined ? '' : redactedHead(command, COMMAND_LIMIT, place);
    return head.trim() === '' ? [{ kind: 'tool', name }] : [{ kind: 'command', command: head }];
  }
  return [{ kind: 'tool', name }];
};

export const toToolEvents = (input: HookInput, place: Place): readonly SpoolEvent[] =>
  input.hook_event_name !== 'PostToolUse' || nonEmpty(input.tool_name) === undefined ? [] : toolEventsFor(input.tool_name ?? '', input.tool_input, place);

const textEventOf = (kind: 'prompt' | 'last', text: string): SpoolEvent | null => (text.trim() === '' ? null : { kind, text });

const textEvent = (kind: 'prompt' | 'last', text: string | undefined, limit: number, place: Place): SpoolEvent | null => textEventOf(kind, text === undefined ? '' : redactedHead(text, limit, place));

export const toPromptEvent = (input: HookInput, place: Place): SpoolEvent | null => (input.hook_event_name === 'UserPromptSubmit' ? textEvent('prompt', input.prompt, PROMPT_LIMIT, place) : null);

export const toLastEvent = (input: HookInput, place: Place): SpoolEvent | null => (input.hook_event_name === 'Stop' ? textEvent('last', input.last_assistant_message, LAST_LIMIT, place) : null);
