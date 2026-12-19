import { describe, expect, it } from 'vitest';

import { detectAgent, isRecorded, projectKey, resolveConfig } from './config.ts';

const base = { BOT2CH_URL: 'https://bbs.example.com' };

describe('resolveConfig', () => {
  it('returns null without a url', () => {
    expect(resolveConfig({}, {}, 'codex')).toBeNull();
    expect(resolveConfig({ BOT2CH_URL: '' }, {}, 'codex')).toBeNull();
  });

  it('returns null when disabled', () => {
    expect(resolveConfig({ ...base, BOT2CH_MEMORY_DISABLED: '1' }, {}, 'codex')).toBeNull();
  });

  it('fills defaults', () => {
    expect(resolveConfig(base, {}, 'codex')).toEqual({
      url: 'https://bbs.example.com',
      clientID: null,
      clientSecret: null,
      board: 'agent-memory',
      name: 'codex',
      summarizer: 'none',
      include: [],
      secret: null,
    });
  });

  it('strips a trailing slash from the url', () => {
    expect(resolveConfig({ BOT2CH_URL: 'https://bbs.example.com/' }, {}, 'codex')?.url).toBe('https://bbs.example.com');
  });

  it('prefers option over env over file', () => {
    const env = {
      CLAUDE_PLUGIN_OPTION_BOARD: 'from-option',
      BOT2CH_MEMORY_BOARD: 'from-env',
      CLAUDE_PLUGIN_OPTION_NAME: '',
      BOT2CH_MEMORY_NAME: 'env-name',
      ...base,
    };
    const config = resolveConfig(env, { board: 'from-file', name: 'file-name', url: 'https://file.example.com' }, 'codex');
    expect(config?.board).toBe('from-option');
    expect(config?.name).toBe('env-name');
    expect(config?.url).toBe('https://bbs.example.com');
  });

  it('falls back to the file', () => {
    const config = resolveConfig({}, { url: 'https://file.example.com', clientID: 'id', clientSecret: 's', secret: 'x', board: 'b', name: 'n' }, 'claude-code');
    expect(config).toMatchObject({ url: 'https://file.example.com', clientID: 'id', clientSecret: 's', secret: 'x', board: 'b', name: 'n' });
  });

  it('reads credentials from options', () => {
    const config = resolveConfig(
      { CLAUDE_PLUGIN_OPTION_URL: 'https://o.example.com', CLAUDE_PLUGIN_OPTION_CLIENT_ID: 'i', CLAUDE_PLUGIN_OPTION_CLIENT_SECRET: 's', CLAUDE_PLUGIN_OPTION_SECRET: 'x' },
      {},
      'claude-code',
    );
    expect(config).toMatchObject({ clientID: 'i', clientSecret: 's', secret: 'x' });
  });

  it('splits include on commas and trims', () => {
    expect(resolveConfig({ ...base, BOT2CH_MEMORY_INCLUDE: 'a/*, b/c' }, {}, 'codex')?.include).toEqual(['a/*', 'b/c']);
    expect(resolveConfig({ ...base, CLAUDE_PLUGIN_OPTION_INCLUDE: ' a/* ,,b/c ' }, {}, 'codex')?.include).toEqual(['a/*', 'b/c']);
  });

  it('prefers the option include over env over file', () => {
    const file = { include: ['file/*'] };
    const env = { ...base, BOT2CH_MEMORY_INCLUDE: 'env/*' };
    expect(resolveConfig({ ...env, CLAUDE_PLUGIN_OPTION_INCLUDE: 'opt/*' }, file, 'codex')?.include).toEqual(['opt/*']);
    expect(resolveConfig(env, file, 'codex')?.include).toEqual(['env/*']);
    expect(resolveConfig(base, file, 'codex')?.include).toEqual(['file/*']);
  });

  it('stays enabled when DISABLED is not 1', () => {
    expect(resolveConfig({ ...base, BOT2CH_MEMORY_DISABLED: '0' }, {}, 'codex')).not.toBeNull();
  });

  it('strips every trailing slash', () => {
    expect(resolveConfig({ BOT2CH_URL: 'https://bbs.example.com//' }, {}, 'codex')?.url).toBe('https://bbs.example.com');
  });

  it('accepts an include array from the file', () => {
    expect(resolveConfig(base, { include: ['a/*', 'b/c', 3] }, 'codex')?.include).toEqual(['a/*', 'b/c']);
  });

  it('coerces an unknown summarizer to none', () => {
    expect(resolveConfig({ ...base, BOT2CH_MEMORY_SUMMARIZER: 'gpt' }, {}, 'codex')?.summarizer).toBe('none');
    expect(resolveConfig({ ...base, BOT2CH_MEMORY_SUMMARIZER: 'claude' }, {}, 'codex')?.summarizer).toBe('claude');
    expect(resolveConfig(base, { summarizer: 'codex' }, 'claude-code')?.summarizer).toBe('codex');
  });

  it('ignores a file that is not an object', () => {
    expect(resolveConfig(base, 'oops', 'codex')?.board).toBe('agent-memory');
    expect(resolveConfig(base, null, 'codex')?.board).toBe('agent-memory');
    expect(resolveConfig(base, [1], 'codex')?.board).toBe('agent-memory');
  });

  it('ignores non-string file values', () => {
    expect(resolveConfig(base, { board: 5, secret: {} }, 'codex')).toMatchObject({ board: 'agent-memory', secret: null });
  });
});

describe('detectAgent', () => {
  it('is codex when PLUGIN_ROOT is set', () => {
    expect(detectAgent({ PLUGIN_ROOT: '/p', CLAUDE_PLUGIN_ROOT: '/p' })).toBe('codex');
  });

  it('ignores CODEX_ variables exported by the user', () => {
    expect(detectAgent({ CODEX_HOME: '/x', CLAUDE_PLUGIN_ROOT: '/p' })).toBe('claude-code');
  });

  it('is claude-code when only CLAUDE_PLUGIN_ROOT is set', () => {
    expect(detectAgent({ CLAUDE_PLUGIN_ROOT: '/p' })).toBe('claude-code');
    expect(detectAgent({})).toBe('claude-code');
  });

  it('ignores empty values', () => {
    expect(detectAgent({ PLUGIN_ROOT: '', CODEX_HOME: '' })).toBe('claude-code');
  });
});

describe('projectKey', () => {
  it.each([
    ['git@example.com:o/r.git', 'example.com/o/r'],
    ['https://example.com/o/r', 'example.com/o/r'],
    ['ssh://git@example.com/o/r.git', 'example.com/o/r'],
    ['https://example.com/o/r/', 'example.com/o/r'],
    ['https://example.com/g/sub/r.git', 'example.com/g/sub/r'],
    ['https://user:pw@Example.COM:8443/o/R.git', 'example.com/o/R'],
    ['ssh://git@example.com:2222/o/r.git', 'example.com/o/r'],
  ])('normalizes %s', (url, key) => {
    expect(projectKey(url, '/x/y')).toBe(key);
  });

  it('keeps different hosts apart', () => {
    expect(projectKey('git@example.com:o/r.git', '/x')).not.toBe(projectKey('git@example.org:o/r.git', '/x'));
  });

  it('falls back to the directory name', () => {
    expect(projectKey(null, '/x/dir')).toBe('dir');
    expect(projectKey('', '/x/dir')).toBe('dir');
    expect(projectKey('not a url', '/x/dir')).toBe('dir');
    expect(projectKey('https://example.com/', '/x/dir')).toBe('dir');
  });
});

describe('isRecorded', () => {
  it('matches a glob against the full key', () => {
    expect(isRecorded('example.com/o/r', ['example.com/o/*'], false)).toBe(true);
    expect(isRecorded('example.com/o/r', ['x/*', 'example.com/o/r'], false)).toBe(true);
    expect(isRecorded('example.org/o/r', ['example.com/o/*'], false)).toBe(false);
    expect(isRecorded('example.com/o/r', ['o/*'], false)).toBe(false);
  });

  it('lets * match within one segment only', () => {
    expect(isRecorded('example.com/o/a/b', ['example.com/o/*'], false)).toBe(false);
  });

  it('lets ** match across segments', () => {
    expect(isRecorded('example.com/o/a/b', ['example.com/o/**'], false)).toBe(true);
    expect(isRecorded('example.com/o/r', ['**'], false)).toBe(true);
  });

  it('is not recorded without include or marker', () => {
    expect(isRecorded('o/r', [], false)).toBe(false);
  });

  it('is recorded with a marker', () => {
    expect(isRecorded('o/r', [], true)).toBe(true);
  });

  it('treats regex characters literally and anchors the match', () => {
    expect(isRecorded('o/r', ['o.r'], false)).toBe(false);
    expect(isRecorded('xo/r', ['o/r'], false)).toBe(false);
    expect(isRecorded('o/rx', ['o/r'], false)).toBe(false);
  });
});
