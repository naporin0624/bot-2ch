import { describe, expect, it } from 'vitest';

import { isEmptyTurn, renderDigest } from './digest.ts';

import type { DigestMeta } from './digest.ts';
import type { SpoolEvent } from './events.ts';

const meta: DigestMeta = { sessionID: 'abcdef1234567890', agent: 'claude-code', model: 'opus', home: '/home/u' };
const prompt = (text: string): SpoolEvent => ({ kind: 'prompt', text });
const edit = (path: string): SpoolEvent => ({ kind: 'edit', path });
const command = (c: string): SpoolEvent => ({ kind: 'command', command: c });
const last = (text: string): SpoolEvent => ({ kind: 'last', text });
const render = (events: readonly SpoolEvent[], m: DigestMeta = meta): string => renderDigest(events, m) ?? '';

describe('renderDigest sections', () => {
  it('renders every section in order and joins them with a blank line', () => {
    const out = render([prompt('fix it'), edit('a.ts'), command('pnpm test'), last('done')]);
    expect(out).toBe(['**依頼**: fix it', '**変更**: `a.ts`', '**実行**: `pnpm test`', '**結果**: done', '<sub>session abcdef12 · claude-code · opus</sub>'].join('\n\n'));
  });

  it('omits sections that have no events', () => {
    const out = render([prompt('hello'), edit('a.ts')]);
    expect(out).toContain('**依頼**');
    expect(out).toContain('**変更**');
    expect(out).not.toContain('**実行**');
    expect(out).not.toContain('**結果**');
  });

  it('renders exactly the sections that have content and no request line without prompts', () => {
    expect(render([edit('a.ts'), last('')])).toBe(['**変更**: `a.ts`', '<sub>session abcdef12 · claude-code · opus</sub>'].join('\n\n'));
    expect(render([prompt('p'), last('')])).toBe(['**依頼**: p', '<sub>session abcdef12 · claude-code · opus</sub>'].join('\n\n'));
  });

  it('collapses every newline of a listed prompt', () => {
    expect(render([prompt('a\nb\nc'), prompt('d')])).toContain('**依頼**:\n- a b c\n- d\n');
  });

  it('sizes the fence by the longest backtick run, not the first', () => {
    expect(render([edit('a`b``c')])).toContain('**変更**: ``` a`b``c ```');
  });

  it('ignores tool events', () => {
    const out = render([prompt('x'), { kind: 'tool', name: 'WebSearch' }]);
    expect(out).not.toContain('WebSearch');
  });
});

describe('renderDigest 依頼', () => {
  it('inlines a single prompt', () => {
    expect(render([prompt('only one'), edit('a.ts')])).toContain('**依頼**: only one\n');
  });

  it('lists several prompts as bullets with newlines collapsed', () => {
    const out = render([prompt('first\nline'), prompt('second'), edit('a.ts')]);
    expect(out).toContain('**依頼**:\n- first line\n- second');
  });
});

describe('renderDigest 変更 and 実行', () => {
  it('dedupes paths keeping first-seen order', () => {
    const out = render([prompt('x'), edit('b.ts'), edit('a.ts'), edit('b.ts')]);
    expect(out).toContain('**変更**: `b.ts` `a.ts`');
  });

  it('caps paths at 20 and marks the overflow', () => {
    const edits = Array.from({ length: 23 }, (_, i) => edit(`f${i}.ts`));
    const out = render(edits);
    expect(out).toContain('`f19.ts` …（+3）');
    expect(out).not.toContain('f20.ts');
  });

  it('shows no marker at exactly 20 paths', () => {
    const out = render(Array.from({ length: 20 }, (_, i) => edit(`f${i}.ts`)));
    expect(out).not.toContain('…（+');
  });

  it('dedupes commands and caps them at 10 with the overflow marker', () => {
    const cmds = Array.from({ length: 12 }, (_, i) => command(`c${i}`));
    const out = render([...cmds, command('c0')]);
    expect(out).toContain('`c9` …（+2）');
    expect(out).not.toContain('`c10`');
  });

  it('fences paths and commands containing backticks with a longer fence', () => {
    const out = render([edit('a`b.ts'), command('echo ``x``')]);
    expect(out).toContain('**変更**: `` a`b.ts ``');
    expect(out).toContain('**実行**: ``` echo ``x`` ```');
  });
});

describe('renderDigest 結果 and footer', () => {
  it('uses the last last event and truncates to 1500 chars', () => {
    const out = render([last('old'), last('z'.repeat(1600))]);
    expect(out).not.toContain('old');
    expect(out).toContain(`**結果**: ${'z'.repeat(1500)}\n`);
    expect(out).not.toContain('z'.repeat(1501));
  });

  it('uses the first 8 chars of the session id and unknown for a missing model', () => {
    const out = render([prompt('x')], { sessionID: '0123456789', agent: 'codex', model: null, home: '/home/u' });
    expect(out.endsWith('<sub>session 01234567 · codex · unknown</sub>')).toBe(true);
  });

  it('redacts secrets in the final string', () => {
    const out = render([prompt(`token ghp_${'a'.repeat(36)}`)]);
    expect(out).toContain('[redacted]');
    expect(out).not.toContain('ghp_');
  });
});

describe('isEmptyTurn', () => {
  it('is true with no events or only a short last message', () => {
    expect(isEmptyTurn([])).toBe(true);
    expect(isEmptyTurn([last('hi'), { kind: 'tool', name: 'Read' }])).toBe(true);
    expect(renderDigest([last('hi')], meta)).toBeNull();
  });

  it('is false at 200 chars of last text and true at 199', () => {
    expect(isEmptyTurn([last('a'.repeat(199))])).toBe(true);
    expect(isEmptyTurn([last('a'.repeat(200))])).toBe(false);
  });

  it('judges only the last last event', () => {
    expect(isEmptyTurn([last('a'.repeat(300)), last('ok')])).toBe(true);
  });

  it.each([[prompt('x')], [edit('a.ts')], [command('ls')]])('is false when a %o is present', (event) => {
    expect(isEmptyTurn([event, last('ok')])).toBe(false);
  });
});

describe('renderDigest: home directory', () => {
  it('writes the home directory as ~ anywhere in the body', () => {
    const out = render([prompt('look at /home/u/a'), edit('/home/u/b.ts'), command('ls /home/u'), last('done in /home/u/c')]);
    expect(out).not.toContain('/home/u');
    expect(out).toContain('~/a');
    expect(out).toContain('`~/b.ts`');
    expect(out).toContain('`ls ~`');
    expect(out).toContain('done in ~/c');
  });

  it('leaves the body alone when the home directory is /', () => {
    expect(render([prompt('see /etc/a')], { ...meta, home: '/' })).toContain('see /etc/a');
  });
});
