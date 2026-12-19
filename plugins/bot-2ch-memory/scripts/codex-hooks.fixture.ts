// Hook stdin and plugin env observed from codex-cli 0.164.0 (`codex exec`, one turn: `cat a.txt`, then apply_patch adding b.txt).
// cwd, PLUGIN_ROOT and PLUGIN_DATA are rewritten to fixed paths; transcript_path is dropped.

const session = { session_id: '01a29003-350d-7e93-af84-62faac0b52a8', cwd: '/repo', model: 'gpt-5.6-sol', permission_mode: 'bypassPermissions' };
const turn = { ...session, turn_id: '01a29003-3aaa-7413-ba28-cfaa9da3946f' };

export const codexSessionStart = { ...session, hook_event_name: 'SessionStart', source: 'startup' };

export const codexUserPromptSubmit = { ...turn, hook_event_name: 'UserPromptSubmit', prompt: "Run `cat a.txt`, then create b.txt containing 'bye' with apply_patch, then say done." };

export const codexPostToolUseShell = {
  ...turn,
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command: 'cat a.txt' },
  tool_response: 'hi\n',
  tool_use_id: 'exec-c284c4d3-e1e8-48c9-ac34-ff1cc9fd7f4c',
};

export const codexPostToolUseApplyPatch = {
  ...turn,
  hook_event_name: 'PostToolUse',
  tool_name: 'apply_patch',
  tool_input: { command: '*** Begin Patch\n*** Add File: b.txt\n+bye\n*** End Patch' },
  tool_response: 'Exit code: 0\nWall time: 0 seconds\nOutput:\nSuccess. Updated the following files:\nA b.txt\n',
  tool_use_id: 'exec-08b6ceb2-3f17-4864-af05-cc43818df339',
};

export const codexStop = { ...turn, hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Done.' };

export const codexPluginEnv = {
  CLAUDE_PLUGIN_ROOT: '/codex/plugins/cache/bot-2ch/bot-2ch-memory/0.1.0',
  PLUGIN_ROOT: '/codex/plugins/cache/bot-2ch/bot-2ch-memory/0.1.0',
  CLAUDE_PLUGIN_DATA: '/codex/plugins/data/bot-2ch-memory-bot-2ch',
  PLUGIN_DATA: '/codex/plugins/data/bot-2ch-memory-bot-2ch',
  CODEX_HOME: '/codex',
};
