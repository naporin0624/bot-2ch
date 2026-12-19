import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseHookInput, toLastEvent as lastIn, toPromptEvent as promptIn, toToolEvents as toolsIn, type HookInput, type Place } from './events.ts';

// The paths the older cases use sit outside both, so they read as …/<name>.
const PLACE: Place = { root: '/repo', home: '/home/u' };
const toToolEvents = (input: HookInput, place: Place = PLACE): ReturnType<typeof toolsIn> => toolsIn(input, place);
const toPromptEvent = (input: HookInput, place: Place = PLACE): ReturnType<typeof promptIn> => promptIn(input, place);
const toLastEvent = (input: HookInput, place: Place = PLACE): ReturnType<typeof lastIn> => lastIn(input, place);

const base = { session_id: 's1', cwd: '/work' };
const post = (tool_name: string, tool_input: unknown): HookInput => ({
  ...base,
  hook_event_name: 'PostToolUse',
  tool_name,
  tool_input,
});

describe('parseHookInput', () => {
  it('parses the required fields and the optional strings', () => {
    const raw = JSON.stringify({ ...base, hook_event_name: 'Stop', model: 'm', source: 'startup', extra: 1, prompt: 3 });
    expect(parseHookInput(raw)).toEqual({ ...base, hook_event_name: 'Stop', model: 'm', source: 'startup' });
  });

  it.each([
    ['empty', ''],
    ['broken JSON', '{'],
    ['an array', '[]'],
    ['null', 'null'],
    ['missing session_id', JSON.stringify({ hook_event_name: 'Stop', cwd: '/w' })],
    ['missing cwd', JSON.stringify({ hook_event_name: 'Stop', session_id: 's' })],
    ['missing event name', JSON.stringify({ session_id: 's', cwd: '/w' })],
    ['non-string session_id', JSON.stringify({ hook_event_name: 'Stop', session_id: 1, cwd: '/w' })],
  ])('returns null for %s', (_name, raw) => {
    expect(parseHookInput(raw)).toBeNull();
  });

  it('reads every optional string and leaves absent ones out', () => {
    const full = { ...base, hook_event_name: 'PostToolUse', prompt: 'p', tool_name: 'Bash', tool_input: { command: 'ls' }, last_assistant_message: 'l', source: 's', model: 'm' };
    expect(parseHookInput(JSON.stringify(full))).toStrictEqual(full);
    expect(parseHookInput(JSON.stringify({ ...base, hook_event_name: 'Stop' }))).toStrictEqual({ ...base, hook_event_name: 'Stop' });
  });

  it('keeps tool_input as given', () => {
    const raw = JSON.stringify({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { a: 1 } });
    expect(parseHookInput(raw)?.tool_input).toEqual({ a: 1 });
  });
});

describe('toToolEvents: edits', () => {
  it.each(['Edit', 'Write', 'MultiEdit'])('%s uses file_path', (name) => {
    expect(toToolEvents(post(name, { file_path: '/repo/a/b.ts', content: 'secret' }))).toEqual([{ kind: 'edit', path: 'a/b.ts' }]);
  });

  it('NotebookEdit uses notebook_path or file_path', () => {
    expect(toToolEvents(post('NotebookEdit', { notebook_path: '/repo/n.ipynb' }))).toEqual([{ kind: 'edit', path: 'n.ipynb' }]);
    expect(toToolEvents(post('NotebookEdit', { file_path: '/repo/m.ipynb' }))).toEqual([{ kind: 'edit', path: 'm.ipynb' }]);
  });

  it('keeps the path of a secret file and nothing else', () => {
    const events = toToolEvents(post('Write', { file_path: '/repo/p/.env.local', content: 'A=b' }));
    expect(events).toEqual([{ kind: 'edit', path: 'p/.env.local' }]);
  });

  it('falls back to a tool event when there is no path', () => {
    expect(toToolEvents(post('Edit', {}))).toEqual([{ kind: 'tool', name: 'Edit' }]);
    expect(toToolEvents(post('Edit', 'x'))).toEqual([{ kind: 'tool', name: 'Edit' }]);
    expect(toToolEvents(post('Edit', { file_path: '' }))).toEqual([{ kind: 'tool', name: 'Edit' }]);
  });
});

describe('toToolEvents: shell', () => {
  it.each(['Bash', 'shell', 'exec_command'])('%s takes the command string', (name) => {
    expect(toToolEvents(post(name, { command: 'pnpm test' }))).toEqual([{ kind: 'command', command: 'pnpm test' }]);
  });

  it('joins an argv array with spaces', () => {
    expect(toToolEvents(post('shell', { command: ['git', 'status', '-s'] }))).toEqual([{ kind: 'command', command: 'git status -s' }]);
  });

  it('keeps the first 200 characters', () => {
    const [event] = toToolEvents(post('Bash', { command: 'x'.repeat(250) }));
    expect(event).toEqual({ kind: 'command', command: 'x'.repeat(200) });
  });

  it('does not cut a surrogate pair in half', () => {
    const [event] = toToolEvents(post('Bash', { command: 'x'.repeat(199) + '😀' }));
    expect(event).toEqual({ kind: 'command', command: 'x'.repeat(199) });
  });

  it('falls back to a tool event for a missing, empty or odd command', () => {
    expect(toToolEvents(post('Bash', {}))).toEqual([{ kind: 'tool', name: 'Bash' }]);
    expect(toToolEvents(post('Bash', { command: '' }))).toEqual([{ kind: 'tool', name: 'Bash' }]);
    expect(toToolEvents(post('Bash', { command: [1, 2] }))).toEqual([{ kind: 'tool', name: 'Bash' }]);
    expect(toToolEvents(post('Bash', { command: 5 }))).toEqual([{ kind: 'tool', name: 'Bash' }]);
  });
});

describe('toToolEvents: shell edge cases', () => {
  it('falls back to a tool event for a whitespace-only command or an argv with a non-string part', () => {
    expect(toToolEvents(post('Bash', { command: '   ' }))).toEqual([{ kind: 'tool', name: 'Bash' }]);
    expect(toToolEvents(post('shell', { command: ['ls', 1] }))).toEqual([{ kind: 'tool', name: 'shell' }]);
  });

  it('records only the name of a tool that is not a shell even when it has a command', () => {
    expect(toToolEvents(post('WebFetch', { command: 'curl x' }))).toEqual([{ kind: 'tool', name: 'WebFetch' }]);
  });
});

describe('toToolEvents: apply_patch', () => {
  const patch = ['*** Begin Patch', '*** Update File: src/a.ts', '@@', '-x', '+y', '*** Add File: src/b.ts', '+new', '*** Delete File: src/c.ts', '*** Update File: src/a.ts', '*** End Patch'].join(
    '\n',
  );
  const expected = [
    { kind: 'edit', path: 'src/a.ts' },
    { kind: 'edit', path: 'src/b.ts' },
    { kind: 'edit', path: 'src/c.ts' },
  ];

  it.each([
    ['input', { input: patch }],
    ['patch', { patch }],
    ['command (Codex)', { command: patch }],
    ['a plain string', patch],
  ])('reads paths from %s', (_name, tool_input) => {
    expect(toToolEvents(post('apply_patch', tool_input))).toEqual(expected);
  });

  it('trims the path and skips a header without one', () => {
    expect(toToolEvents(post('apply_patch', { input: '*** Update File: src/a.ts  \n' }))).toEqual([{ kind: 'edit', path: 'src/a.ts' }]);
    expect(toToolEvents(post('apply_patch', { input: '*** Update File:   ' }))).toEqual([{ kind: 'tool', name: 'apply_patch' }]);
  });

  it('does not match header-like text elsewhere in a line', () => {
    expect(toToolEvents(post('apply_patch', { input: '+ *** Update File: z' }))).toEqual([{ kind: 'tool', name: 'apply_patch' }]);
  });

  it('falls back to a tool event when no path is found', () => {
    expect(toToolEvents(post('apply_patch', {}))).toEqual([{ kind: 'tool', name: 'apply_patch' }]);
    expect(toToolEvents(post('apply_patch', 7))).toEqual([{ kind: 'tool', name: 'apply_patch' }]);
  });
});

describe('toToolEvents: other', () => {
  it('records only the name of an unknown tool', () => {
    expect(toToolEvents(post('mcp__x__y', { secret: 'v' }))).toEqual([{ kind: 'tool', name: 'mcp__x__y' }]);
  });

  it('returns nothing outside PostToolUse or without a tool name', () => {
    expect(toToolEvents({ ...post('Bash', { command: 'ls' }), hook_event_name: 'Stop' })).toEqual([]);
    expect(toToolEvents({ ...base, hook_event_name: 'PostToolUse' })).toEqual([]);
    expect(toToolEvents({ ...base, hook_event_name: 'PostToolUse', tool_name: '' })).toEqual([]);
  });
});

describe('toPromptEvent', () => {
  const prompt = (p?: string): HookInput => ({ ...base, hook_event_name: 'UserPromptSubmit', ...(p === undefined ? {} : { prompt: p }) });

  it('keeps the first 500 characters', () => {
    expect(toPromptEvent(prompt('a'.repeat(600)))).toEqual({ kind: 'prompt', text: 'a'.repeat(500) });
  });

  it('returns null for a missing or blank prompt or another event', () => {
    expect(toPromptEvent(prompt())).toBeNull();
    expect(toPromptEvent(prompt(' \n'))).toBeNull();
    expect(toPromptEvent({ ...prompt('hi'), hook_event_name: 'Stop' })).toBeNull();
  });
});

describe('toLastEvent', () => {
  const stop = (m?: string): HookInput => ({ ...base, hook_event_name: 'Stop', ...(m === undefined ? {} : { last_assistant_message: m }) });

  it('keeps the first 1500 characters', () => {
    expect(toLastEvent(stop('b'.repeat(1600)))).toEqual({ kind: 'last', text: 'b'.repeat(1500) });
  });

  it('returns null for a missing or blank message or another event', () => {
    expect(toLastEvent(stop())).toBeNull();
    expect(toLastEvent(stop('  '))).toBeNull();
    expect(toLastEvent({ ...stop('done'), hook_event_name: 'UserPromptSubmit' })).toBeNull();
  });
});

describe('redact before truncating', () => {
  const token = 'ghp_' + 'a'.repeat(36);

  it('leaves no token fragment in a cut command', () => {
    const [event] = toToolEvents(post('Bash', { command: 'x'.repeat(189) + ' ' + token }));
    expect(event).toEqual({ kind: 'command', command: 'x'.repeat(189) + ' [redacted]' });
  });

  it('redacts prompt and last text before cutting', () => {
    const prompt = { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'p'.repeat(489) + ' ' + token };
    const stop = { ...base, hook_event_name: 'Stop', last_assistant_message: 'l'.repeat(1489) + ' ' + token };
    expect(toPromptEvent(prompt)).toEqual({ kind: 'prompt', text: 'p'.repeat(489) + ' [redacted]' });
    expect(toLastEvent(stop)).toEqual({ kind: 'last', text: 'l'.repeat(1489) + ' [redacted]' });
  });
});

describe('long hook text', () => {
  it('handles 1 MB of prompt and last text quickly', () => {
    const big = 'a '.repeat(500_000);
    const start = performance.now();
    const prompt = toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: big });
    const last = toLastEvent({ ...base, hook_event_name: 'Stop', last_assistant_message: big });
    expect(performance.now() - start).toBeLessThan(200);
    expect(prompt).toEqual({ kind: 'prompt', text: 'a '.repeat(250) });
    expect(last).toEqual({ kind: 'last', text: 'a '.repeat(750) });
  });
});

describe('cutting at the redaction cap', () => {
  const token = 'ghp_' + 'a'.repeat(36);
  const many = Array.from({ length: 120 }, () => token).join(' ') + ' tail';

  it('never lets a cut token through', () => {
    const prompt = toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: many });
    const command = toToolEvents(post('Bash', { command: many }));
    const last = toLastEvent({ ...base, hook_event_name: 'Stop', last_assistant_message: [many, many, many].join(' ') });
    [prompt, ...command, last].forEach((event) => {
      const text = JSON.stringify(event);
      expect(text).not.toContain('ghp_');
      expect(text).not.toContain('aaaa');
    });
    expect(prompt).not.toBeNull();
  });

  it('drops a long text that has no whitespace to cut at', () => {
    const blob = 'a'.repeat(1_000_000);
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: blob })).toBeNull();
    expect(toLastEvent({ ...base, hook_event_name: 'Stop', last_assistant_message: blob })).toBeNull();
    expect(toToolEvents(post('Bash', { command: blob }))).toEqual([{ kind: 'tool', name: 'Bash' }]);
  });
});

describe('quoted secret cut at the cap', () => {
  it('redacts an unterminated quoted value', () => {
    const token = 'ghp_' + 'a'.repeat(236);
    const head = Array.from({ length: 8 }, () => token).join(' ');
    const filler = 'w '.repeat(Math.ceil((2000 - head.length - 30) / 2));
    const text = `${head} ${filler}password="hunter2 verysecret tail`.padEnd(2300, ' z');
    const event = toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: text });
    expect(JSON.stringify(event)).not.toContain('hunter2');
    expect(JSON.stringify(event)).not.toContain('verysecret');
  });
});

describe('cutting text to its limit', () => {
  const prompt = (p: string): HookInput => ({ ...base, hook_event_name: 'UserPromptSubmit', prompt: p });

  it('drops a high surrogate left at the cut, from U+D800 to U+DBFF', () => {
    expect(toPromptEvent(prompt('a'.repeat(499) + '\u{10000}'))).toEqual({ kind: 'prompt', text: 'a'.repeat(499) });
    expect(toPromptEvent(prompt('a'.repeat(499) + '\u{10FFFF}'))).toEqual({ kind: 'prompt', text: 'a'.repeat(499) });
  });

  it('keeps a non-surrogate character above U+DBFF at the cut', () => {
    expect(toPromptEvent(prompt('ｘ'.repeat(600)))).toEqual({ kind: 'prompt', text: 'ｘ'.repeat(500) });
  });

  it('keeps a text shorter than the limit as it is, even when it ends in a lone high surrogate', () => {
    expect(toPromptEvent(prompt('ab\uD83D'))).toEqual({ kind: 'prompt', text: 'ab\uD83D' });
  });

  it('keeps a text of exactly the redaction cap without whitespace', () => {
    expect(toPromptEvent(prompt('a'.repeat(2000)))).toEqual({ kind: 'prompt', text: 'a'.repeat(500) });
  });

  it('looks for whitespace only inside the redaction cap', () => {
    expect(toPromptEvent(prompt(`${'a'.repeat(2000)} b`))).toBeNull();
  });
});

describe('paths on the board', () => {
  const dirs: string[] = [];
  afterEach(() => {
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
  });

  it.each([
    ['a file in the project, relative to its root', '/repo/src/a.ts', 'src/a.ts'],
    ['a file under the home directory, with ~', '/home/u/notes/x.md', '~/notes/x.md'],
    ['any other absolute file, as …/<name>', '/etc/hosts', '…/hosts'],
    ['a sibling whose name starts like the root', '/repo-other/a.ts', '…/a.ts'],
    ['a relative path, as given', 'src/b.ts', 'src/b.ts'],
  ])('writes %s', (_name, filePath, shown) => {
    expect(toToolEvents(post('Write', { file_path: filePath }))).toEqual([{ kind: 'edit', path: shown }]);
  });

  it('makes apply_patch paths relative the same way', () => {
    expect(toToolEvents(post('apply_patch', { input: '*** Update File: /repo/a.ts\n*** Add File: /home/u/b.ts' }))).toEqual([
      { kind: 'edit', path: 'a.ts' },
      { kind: 'edit', path: '~/b.ts' },
    ]);
  });

  it('reads a file through a symlinked path against the real root', () => {
    const real = realpathSync(mkdtempSync(join(tmpdir(), 'bot2ch-place-')));
    dirs.push(real);
    mkdirSync(join(real, 'repo', 'src'), { recursive: true });
    writeFileSync(join(real, 'repo', 'src', 'a.ts'), '');
    symlinkSync(join(real, 'repo'), join(real, 'link'));
    const place: Place = { root: join(real, 'repo'), home: '/home/u' };
    expect(toToolEvents(post('Edit', { file_path: join(real, 'link', 'src', 'a.ts') }), place)).toEqual([{ kind: 'edit', path: 'src/a.ts' }]);
    expect(toToolEvents(post('Write', { file_path: join(real, 'link', 'src', 'new.ts') }), place)).toEqual([{ kind: 'edit', path: 'src/new.ts' }]);
  });

  it('replaces the home directory with ~ in prompts, commands and the last message', () => {
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'read /home/u/a and /home/u' })).toEqual({ kind: 'prompt', text: 'read ~/a and ~' });
    expect(toToolEvents(post('Bash', { command: 'cat "/home/u/.zshrc"' }))).toEqual([{ kind: 'command', command: 'cat "~/.zshrc"' }]);
    expect(toLastEvent({ ...base, hook_event_name: 'Stop', last_assistant_message: 'wrote /home/u/x.md' })).toEqual({ kind: 'last', text: 'wrote ~/x.md' });
  });

  it('leaves a longer name that starts with the home directory alone', () => {
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: '/home/u2/a /home/u.bak' })).toEqual({ kind: 'prompt', text: '/home/u2/a /home/u.bak' });
  });

  it.each([
    ['the root itself', '/repo', '…/repo'],
    ['a file whose name starts with two dots', '/repo/..notes.md', '..notes.md'],
    ['the parent of the root', '/', '…/'],
  ])('writes %s', (_name, filePath, shown) => {
    expect(toToolEvents(post('Write', { file_path: filePath }))).toEqual([{ kind: 'edit', path: shown }]);
  });

  it('reads a symlinked file by the file it points to', () => {
    const real = realpathSync(mkdtempSync(join(tmpdir(), 'bot2ch-place-')));
    dirs.push(real);
    mkdirSync(join(real, 'repo', 'src'), { recursive: true });
    mkdirSync(join(real, 'elsewhere'));
    writeFileSync(join(real, 'repo', 'src', 'a.ts'), '');
    symlinkSync(join(real, 'repo', 'src', 'a.ts'), join(real, 'elsewhere', 'link.ts'));
    const place: Place = { root: join(real, 'repo'), home: '/home/u' };
    expect(toToolEvents(post('Edit', { file_path: join(real, 'elsewhere', 'link.ts') }), place)).toEqual([{ kind: 'edit', path: 'src/a.ts' }]);
  });

  it('treats a home directory with trailing slashes as the directory itself', () => {
    const place: Place = { root: '/repo', home: '/home/u//' };
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'see /home/u/x' }, place)).toEqual({ kind: 'prompt', text: 'see ~/x' });
    expect(toToolEvents(post('Write', { file_path: '/home/u/x.md' }), place)).toEqual([{ kind: 'edit', path: '~/x.md' }]);
  });

  it('matches the home directory literally, not as a pattern', () => {
    const place: Place = { root: '/repo', home: '/home/a+b.c' };
    const prompt = '/home/a+b.c/x /home/aabXc/y /home/a+bXc/z';
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt }, place)).toEqual({ kind: 'prompt', text: '~/x /home/aabXc/y /home/a+bXc/z' });
  });

  it('writes no file as under home when home is / or only slashes', () => {
    for (const home of ['/', '//', '']) expect(toToolEvents(post('Write', { file_path: '/etc/hosts' }), { root: '/repo', home })).toEqual([{ kind: 'edit', path: '…/hosts' }]);
  });

  it('replaces nothing when the home directory is / or empty', () => {
    const text = 'see /etc/a';
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: text }, { root: '/repo', home: '/' })).toEqual({ kind: 'prompt', text });
    expect(toPromptEvent({ ...base, hook_event_name: 'UserPromptSubmit', prompt: text }, { root: '/repo', home: '' })).toEqual({ kind: 'prompt', text });
  });
});
