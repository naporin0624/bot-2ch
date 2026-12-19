import { redact } from './redact.ts';
import { fromThrowable } from './result.ts';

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

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null && key in value ? Reflect.get(value, key) : undefined);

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

const redactedHead = (text: string, limit: number): string => truncate(redact(capForRedaction(text, limit)), limit);

export const parseHookInput = (raw: string): HookInput | null => {
  const parsed = fromThrowable(
    () => JSON.parse(raw) as unknown,
    () => null,
  );
  if (!parsed.ok) return null;
  const { value } = parsed;
  const hook = str(field(value, 'hook_event_name'));
  const session = str(field(value, 'session_id'));
  const cwd = str(field(value, 'cwd'));
  if (hook === undefined || session === undefined || cwd === undefined) return null;
  return {
    hook_event_name: hook,
    session_id: session,
    cwd,
    ...optional('prompt', str(field(value, 'prompt'))),
    ...optional('tool_name', str(field(value, 'tool_name'))),
    ...(field(value, 'tool_input') === undefined ? {} : { tool_input: field(value, 'tool_input') }),
    ...optional('last_assistant_message', str(field(value, 'last_assistant_message'))),
    ...optional('source', str(field(value, 'source'))),
    ...optional('model', str(field(value, 'model'))),
  };
};

const nonEmpty = (text: string | undefined): string | undefined => (text === undefined || text === '' ? undefined : text);

const commandText = (toolInput: unknown): string | undefined => {
  const command = field(toolInput, 'command');
  if (Array.isArray(command)) return command.every((part) => typeof part === 'string') ? command.join(' ') : undefined;
  return nonEmpty(str(command));
};

const patchText = (toolInput: unknown): string | undefined => str(toolInput) ?? str(field(toolInput, 'input')) ?? str(field(toolInput, 'patch'));

const patchPaths = (toolInput: unknown): readonly string[] => {
  const paths = Array.from((patchText(toolInput) ?? '').matchAll(PATCH_PATH), (match) => match.slice(1).join('').trim());
  return [...new Set(paths.filter((path) => path !== ''))];
};

const toEdits = (paths: readonly string[], name: string): readonly SpoolEvent[] => (paths.length === 0 ? [{ kind: 'tool', name }] : paths.map((path): SpoolEvent => ({ kind: 'edit', path })));

const toolEventsFor = (name: string, toolInput: unknown): readonly SpoolEvent[] => {
  if (FILE_EDIT_TOOLS.has(name)) {
    const path = nonEmpty(str(field(toolInput, 'file_path')) ?? str(field(toolInput, 'notebook_path')));
    return toEdits(path === undefined ? [] : [path], name);
  }
  if (name === 'apply_patch') return toEdits(patchPaths(toolInput), name);
  if (SHELL_TOOLS.has(name)) {
    const command = commandText(toolInput);
    const head = command === undefined ? '' : redactedHead(command, COMMAND_LIMIT);
    return head.trim() === '' ? [{ kind: 'tool', name }] : [{ kind: 'command', command: head }];
  }
  return [{ kind: 'tool', name }];
};

export const toToolEvents = (input: HookInput): readonly SpoolEvent[] =>
  input.hook_event_name !== 'PostToolUse' || nonEmpty(input.tool_name) === undefined ? [] : toolEventsFor(input.tool_name ?? '', input.tool_input);

const textEventOf = (kind: 'prompt' | 'last', text: string): SpoolEvent | null => (text.trim() === '' ? null : { kind, text });

const textEvent = (kind: 'prompt' | 'last', text: string | undefined, limit: number): SpoolEvent | null => textEventOf(kind, text === undefined ? '' : redactedHead(text, limit));

export const toPromptEvent = (input: HookInput): SpoolEvent | null => (input.hook_event_name === 'UserPromptSubmit' ? textEvent('prompt', input.prompt, PROMPT_LIMIT) : null);

export const toLastEvent = (input: HookInput): SpoolEvent | null => (input.hook_event_name === 'Stop' ? textEvent('last', input.last_assistant_message, LAST_LIMIT) : null);
