import { describe, expect, it } from 'vitest';
import { CLIENT_NAMES, CLIENTS, isClientName, PERSONAL_FILES } from './agent-clients';

const lines = (...events: readonly object[]): string => ['a line of text', '{"type":"res', ...events.map((event) => JSON.stringify(event)), ''].join('\n');
const item = (fields: object) => ({ type: 'item.completed', item: fields });

it('knows its clients', () => {
  expect(CLIENT_NAMES).toEqual(['claude', 'codex']);
  expect(['claude', 'codex', 'toString', ''].map(isClientName)).toEqual([true, true, false, false]);
});

it('knows the instructions a client cannot be kept from', () => {
  expect(PERSONAL_FILES).toEqual({ claude: [], codex: ['.codex/AGENTS.md', '.codex/AGENTS.override.md'] });
});

describe('claude', () => {
  it('is given this board and nothing else', () => {
    const args = CLIENTS.claude.args('http://board', 'question');
    expect(args).toMatchInlineSnapshot(`
      [
        "-p",
        "question",
        "--strict-mcp-config",
        "--mcp-config",
        "{"mcpServers":{"board":{"type":"http","url":"http://board"}}}",
        "--setting-sources",
        "",
        "--tools",
        "",
        "--disable-slash-commands",
        "--allowedTools",
        "mcp__board",
        "--no-session-persistence",
        "--output-format",
        "stream-json",
        "--verbose",
      ]
    `);
    expect(CLIENTS.claude.args('http://board', 'question', 'a-model')).toEqual([...args, '--model', 'a-model']);
  });

  it('is read from its first and last events', () => {
    const output = lines(
      { type: 'system', subtype: 'status' },
      { type: 'other', subtype: 'init', model: 'other', tools: ['Other'] },
      { type: 'system', subtype: 'init', model: 'm', tools: ['mcp__board__search', 'Bash'] },
      { type: 'assistant' },
      { type: 'result', result: 'early' },
      { type: 'result', subtype: 'success', is_error: false, result: '答え: 1', usage: { input_tokens: 1, cache_read_input_tokens: 20, cache_creation_input_tokens: 300 } },
      { type: 'other', result: 'late' },
    );
    expect(CLIENTS.claude.read(output)).toEqual({ ended: true, message: '答え: 1', model: 'm', inputTokens: 321, foreign: ['Bash'] });
  });

  it.each([
    { type: 'result', subtype: 'success', is_error: true },
    { type: 'result', subtype: 'error_max_turns', is_error: false },
  ])('has not ended with %j', (event) => {
    expect(CLIENTS.claude.read(lines(event)).ended).toBe(false);
  });

  it('is empty when it did not start', () => {
    expect(CLIENTS.claude.read('Not logged in')).toEqual({ ended: false, message: '', model: undefined, inputTokens: 0, foreign: [] });
  });
});

describe('codex', () => {
  it('is given this board and nothing else', () => {
    const args = CLIENTS.codex.args('http://board', 'question');
    expect(args).toMatchInlineSnapshot(`
      [
        "exec",
        "--ignore-user-config",
        "--ignore-rules",
        "--ephemeral",
        "--skip-git-repo-check",
        "--json",
        "-s",
        "read-only",
        "-c",
        "mcp_servers.board.url="http://board"",
        "-c",
        "mcp_servers.board.default_tools_approval_mode="approve"",
        "-c",
        "approval_policy="never"",
        "-c",
        "web_search="disabled"",
        "-c",
        "features.shell_tool=false",
        "-c",
        "features.apps=false",
        "-c",
        "features.plugins=false",
        "-c",
        "features.hooks=false",
        "-c",
        "skills.include_instructions=false",
        "question",
      ]
    `);
    expect(CLIENTS.codex.args('http://board', 'question', 'a-model')).toEqual([...args.slice(0, -1), '-m', 'a-model', 'question']);
  });

  it('is read from its items and its last turn', () => {
    const output = lines(
      { type: 'item.started', item: { type: 'command_execution' } },
      item({ type: 'agent_message', text: '調べます' }),
      item({ type: 'reasoning' }),
      item({ type: 'tool_call', tool: 'exec' }),
      item({ type: 'todo_list' }),
      item({ type: 'error' }),
      item({ type: 'mcp_tool_call', server: 'board', tool: 'search' }),
      item({ type: 'mcp_tool_call', server: 'other', tool: 'read' }),
      item({ type: 'web_search' }),
      item({ type: 'agent_message', text: '答え: 1' }),
      item({ type: 'reasoning', text: 'late' }),
      { type: 'turn.completed', usage: { input_tokens: 5, cached_input_tokens: 4 } },
      { type: 'other', usage: { input_tokens: 9 } },
    );
    expect(CLIENTS.codex.read(output)).toEqual({ ended: true, message: '答え: 1', model: undefined, inputTokens: 5, foreign: ['other.read', 'web_search'] });
  });

  it('is empty when it did not start', () => {
    expect(CLIENTS.codex.read('{"type":"error"}\n{"type":"item.completed","item":null}')).toEqual({ ended: false, message: '', model: undefined, inputTokens: 0, foreign: [''] });
  });
});
