import { describe, expect, it } from 'vitest';

import { codexPluginEnv, codexPostToolUseApplyPatch, codexPostToolUseShell, codexSessionStart, codexStop, codexUserPromptSubmit } from './codex-hooks.fixture.ts';
import { detectAgent } from './config.ts';
import { parseHookInput, toLastEvent, toPromptEvent, toToolEvents, type HookInput, type Place } from './events.ts';
import { dataDirOf, isRecallSource } from './runtime.ts';

const PLACE: Place = { root: '/repo', home: '/home/u' };

const parsed = (payload: object): HookInput => {
  const input = parseHookInput(JSON.stringify(payload));
  if (input === null) throw new Error('fixture did not parse');
  return input;
};

describe('Codex hook payloads (codex-cli 0.164.0)', () => {
  it('reads the session, cwd and model every event carries', () => {
    for (const payload of [codexSessionStart, codexUserPromptSubmit, codexPostToolUseShell, codexPostToolUseApplyPatch, codexStop]) {
      expect(parsed(payload)).toMatchObject({ session_id: '01a29003-350d-7e93-af84-62faac0b52a8', cwd: '/repo', model: 'gpt-5.6-sol' });
    }
  });

  it('recalls on a startup SessionStart', () => {
    expect(isRecallSource(parsed(codexSessionStart).source)).toBe(true);
  });

  it('takes the prompt from UserPromptSubmit', () => {
    expect(toPromptEvent(parsed(codexUserPromptSubmit), PLACE)).toEqual({ kind: 'prompt', text: "Run `cat a.txt`, then create b.txt containing 'bye' with apply_patch, then say done." });
  });

  it('takes the command from a Bash PostToolUse', () => {
    expect(toToolEvents(parsed(codexPostToolUseShell), PLACE)).toEqual([{ kind: 'command', command: 'cat a.txt' }]);
  });

  it('takes the edited path from an apply_patch PostToolUse, whose patch is in tool_input.command', () => {
    expect(toToolEvents(parsed(codexPostToolUseApplyPatch), PLACE)).toEqual([{ kind: 'edit', path: 'b.txt' }]);
  });

  it('takes the last message from Stop', () => {
    expect(toLastEvent(parsed(codexStop), PLACE)).toEqual({ kind: 'last', text: 'Done.' });
  });
});

describe('Codex plugin env (codex-cli 0.164.0)', () => {
  it('is detected as codex', () => {
    expect(detectAgent(codexPluginEnv)).toBe('codex');
  });

  it('keeps data in the plugin data dir Codex passes', () => {
    expect(dataDirOf(codexPluginEnv, '/home/u')).toBe('/codex/plugins/data/bot-2ch-memory-bot-2ch');
  });
});
