// The two agents of `pnpm context:agents`: how each is started with this one board and nothing else of the machine's
// (no settings, plugins, other MCP servers, shell or web), and how its JSON lines are read.

export const CLIENT_NAMES = ['claude', 'codex'] as const;
export type ClientName = (typeof CLIENT_NAMES)[number];

export type AgentRun = {
  /** False when it was stopped or failed: such a run is no answer, right or wrong. */
  readonly ended: boolean;
  /** The last message; empty when the agent ended without one. */
  readonly message: string;
  readonly model: string | undefined;
  /** As the client counts them, cached ones included, over all its requests. */
  readonly inputTokens: number;
  /** Tools other than the board's that it had or used. */
  readonly foreign: readonly string[];
};

type Client = { readonly args: (boardURL: string, prompt: string, model?: string) => readonly string[]; readonly read: (output: string) => AgentRun };
type Fields = Readonly<Record<string, unknown>>;

const SERVER = 'board';

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null;
const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {});
const textIn = (value: unknown): string => (typeof value === 'string' ? value : '');
const numberIn = (value: unknown): number => (typeof value === 'number' ? value : 0);

/** A line that was cut off, by a client stopped in the middle of it, holds no event. */
const eventIn = (line: string): Fields => {
  try {
    return fieldsOf(JSON.parse(line));
  } catch {
    return {};
  }
};
const eventsIn = (output: string): readonly Fields[] => output.split('\n').map(eventIn);

const readClaude = (output: string): AgentRun => {
  const events = eventsIn(output);
  const started = fieldsOf(events.find(({ type, subtype }) => type === 'system' && subtype === 'init'));
  const ended = fieldsOf(events.findLast(({ type }) => type === 'result'));
  const usage = fieldsOf(ended['usage']);
  const tools = Array.isArray(started['tools']) ? started['tools'].map(textIn) : [];
  return {
    ended: ended['subtype'] === 'success' && ended['is_error'] !== true,
    message: textIn(ended['result']),
    model: textIn(started['model']) || undefined,
    inputTokens: numberIn(usage['input_tokens']) + numberIn(usage['cache_read_input_tokens']) + numberIn(usage['cache_creation_input_tokens']),
    foreign: tools.filter((tool) => !tool.startsWith(`mcp__${SERVER}__`)),
  };
};

/** What Codex may do besides calling the board. Its `tool_call` is the wrapper it calls MCP tools from. */
const CODEX_OWN = new Set(['agent_message', 'reasoning', 'tool_call', 'todo_list', 'error']);

const foreignItem = ({ type, server, tool }: Fields): readonly string[] => {
  if (type === 'mcp_tool_call') return server === SERVER ? [] : [`${textIn(server)}.${textIn(tool)}`];
  return CODEX_OWN.has(textIn(type)) ? [] : [textIn(type)];
};

const readCodex = (output: string): AgentRun => {
  const events = eventsIn(output);
  const items = events.filter(({ type }) => type === 'item.completed').map(({ item }) => fieldsOf(item));
  const completed = events.findLast(({ type }) => type === 'turn.completed');
  return {
    ended: completed !== undefined,
    message: textIn(items.findLast(({ type }) => type === 'agent_message')?.['text']),
    model: undefined,
    inputTokens: numberIn(fieldsOf(completed?.['usage'])['input_tokens']),
    foreign: items.flatMap(foreignItem),
  };
};

const claudeArgs = (boardURL: string, prompt: string, model?: string): readonly string[] => [
  '-p',
  prompt,
  '--strict-mcp-config',
  '--mcp-config',
  JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url: boardURL } } }),
  '--setting-sources',
  '',
  '--tools',
  '',
  '--disable-slash-commands',
  '--allowedTools',
  `mcp__${SERVER}`,
  '--no-session-persistence',
  '--output-format',
  'stream-json',
  '--verbose',
  ...(model === undefined ? [] : ['--model', model]),
];

const codexArgs = (boardURL: string, prompt: string, model?: string): readonly string[] => [
  'exec',
  '--ignore-user-config',
  '--ignore-rules',
  '--ephemeral',
  '--skip-git-repo-check',
  '--json',
  '-s',
  'read-only',
  ...[
    `mcp_servers.${SERVER}.url="${boardURL}"`,
    `mcp_servers.${SERVER}.default_tools_approval_mode="approve"`,
    'approval_policy="never"',
    'web_search="disabled"',
    'features.shell_tool=false',
    'features.apps=false',
    'features.plugins=false',
    'features.hooks=false',
    'skills.include_instructions=false',
  ].flatMap((setting) => ['-c', setting]),
  ...(model === undefined ? [] : ['-m', model]),
  prompt,
];

/** Personal instructions, from the home folder, that a client reads and no option turns off. */
export const PERSONAL_FILES: Readonly<Record<ClientName, readonly string[]>> = { claude: [], codex: ['.codex/AGENTS.md', '.codex/AGENTS.override.md'] };

export const CLIENTS: Readonly<Record<ClientName, Client>> = { claude: { args: claudeArgs, read: readClaude }, codex: { args: codexArgs, read: readCodex } };

export const isClientName = (name: string): name is ClientName => Object.hasOwn(CLIENTS, name);
