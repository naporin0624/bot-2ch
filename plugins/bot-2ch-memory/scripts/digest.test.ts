import { describe, expect, it } from 'vitest';

import { codexSessionStart, codexUserPromptSubmit } from './codex-hooks.fixture.ts';
import { checkoutOfBody } from './checkout.ts';
import { cpuTime, LINEAR_MS } from './cpu-time.fixture.ts';
import { bodyOf, closeOpenFence, digestOf, isEmptyTurn, renderDigest, repeatingProse } from './digest.ts';

import type { DigestMeta } from './digest.ts';
import type { SpoolEvent } from './events.ts';
import { findUIFences } from '../../../packages/domain/src/ui-spec/fences.ts';

const meta: DigestMeta = { sessionID: 'abcdef1234567890', agent: 'claude-code', model: 'opus', home: '/home/u' };
const prompt = (text: string): SpoolEvent => ({ kind: 'prompt', text });
const edit = (path: string): SpoolEvent => ({ kind: 'edit', path });
const command = (c: string): SpoolEvent => ({ kind: 'command', command: c });
const last = (text: string): SpoolEvent => ({ kind: 'last', text });
const render = (events: readonly SpoolEvent[], m: DigestMeta = meta): string => renderDigest(events, m) ?? '';

const FOOTER = '<sub>session 34567890 · claude-code · opus</sub>';

describe('renderDigest sections', () => {
  it('shows 依頼, 結果 and the changed file names, then the footer', () => {
    const out = render([prompt('fix it'), edit('src/a.ts'), command('pnpm test'), last('done')]);
    expect(out).toBe(['**依頼**: fix it', '**結果**: done', '**変更**: `a.ts`', FOOTER].join('\n\n'));
  });

  // A ui fence makes the server store the post's text a second time (search_text).
  it('writes no ui fence and no command', () => {
    const out = render([prompt('x'), edit('a.ts'), command('pnpm test'), last('done')]);
    expect(out).not.toContain('```ui');
    expect(out).not.toContain('pnpm test');
  });

  it('lists the file names, deduped and capped, so a search finds them', () => {
    const out = render([prompt('x'), edit('src/a/index.ts'), edit('src/b/index.ts'), edit('~/notes/y.md'), edit('dir/')]);
    expect(out).toBe(['**依頼**: x', '**変更**: `index.ts` `y.md` `dir/`', FOOTER].join('\n\n'));
    const many = render(Array.from({ length: 23 }, (_, i) => edit(`d/f${i}.ts`)));
    expect(many).toBe([`**変更**: ${Array.from({ length: 20 }, (_, i) => `\`f${i}.ts\``).join(' ')} …（+3）`, FOOTER].join('\n\n'));
  });

  it('omits sections that have no events', () => {
    const out = render([prompt('hello'), edit('a.ts')]);
    expect(out).toContain('**依頼**');
    expect(out).toContain('**変更**');
    expect(out).not.toContain('**結果**');
  });

  it('renders exactly the sections that have content and no request line without prompts', () => {
    expect(render([edit('a.ts'), last('')])).toBe(['**変更**: `a.ts`', FOOTER].join('\n\n'));
    expect(render([prompt('p'), last('')])).toBe(['**依頼**: p', FOOTER].join('\n\n'));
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

describe('renderDigest 変更', () => {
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

  it('fences a path containing backticks with a longer fence', () => {
    expect(render([edit('a`b.ts')])).toContain('**変更**: `` a`b.ts ``');
  });
});

describe('renderDigest 結果 and footer', () => {
  it('uses the last last event and truncates to 1500 chars', () => {
    const out = render([last('old'), last('z'.repeat(1600))]);
    expect(out).not.toContain('old');
    expect(out).toContain(`**結果**: ${'z'.repeat(1500)}\n`);
    expect(out).not.toContain('z'.repeat(1501));
  });

  it('uses the last 8 chars of the session id and unknown for a missing model', () => {
    const out = render([prompt('x')], { sessionID: '0123456789', agent: 'codex', model: null, home: '/home/u' });
    expect(out.endsWith('<sub>session 23456789 · codex · unknown</sub>')).toBe(true);
  });

  it('tells apart two Codex ids that share their first 8 chars (time-ordered UUIDv7)', () => {
    const label = (sessionID: string): string =>
      render([prompt('x')], { ...meta, sessionID })
        .split('\n')
        .at(-1) ?? '';
    const sessionID = codexSessionStart.session_id;
    const turnID = codexUserPromptSubmit.turn_id;
    expect(sessionID.slice(0, 8)).toBe(turnID.slice(0, 8));
    expect(label(sessionID)).toBe('<sub>session ac0b52a8 · claude-code · opus</sub>');
    expect(label(turnID)).toBe('<sub>session 9da3946f · claude-code · opus</sub>');
  });

  it('labels a Claude Code UUIDv4 by its last 8 chars', () => {
    const out = render([prompt('x')], { ...meta, sessionID: '9f3c2b1e-4d5a-4c7b-8e2f-1a2b3c4d5e6f' });
    expect(out.endsWith('<sub>session 3c4d5e6f · claude-code · opus</sub>')).toBe(true);
  });

  it('redacts secrets in the final string', () => {
    const out = render([prompt(`token ghp_${'a'.repeat(36)}`)]);
    expect(out).toContain('[redacted]');
    expect(out).not.toContain('ghp_');
  });
});

describe('renderDigest: the checkout in the footer', () => {
  const checkout = (branch: string | null, sha: string): SpoolEvent => ({ kind: 'checkout', branch, sha });
  const footerOf = (events: readonly SpoolEvent[]): string => render(events).split('\n').at(-1) ?? '';

  it('ends the footer with the branch and the commit', () => {
    expect(footerOf([prompt('x'), checkout('main', '197a41e')])).toBe('<sub>session 34567890 · claude-code · opus · main@197a41e</sub>');
  });

  it('ends the footer with the commit alone on a detached HEAD', () => {
    expect(footerOf([prompt('x'), checkout(null, '197a41e')])).toBe('<sub>session 34567890 · claude-code · opus · 197a41e</sub>');
  });

  it('keeps the checkout when every turn of the batch ran on it', () => {
    expect(footerOf([prompt('x'), checkout('main', 'aaaaaaa'), last('a'), prompt('y'), checkout('main', 'aaaaaaa')])).toBe('<sub>session 34567890 · claude-code · opus · main@aaaaaaa</sub>');
  });

  it.each([
    ['on different branches', checkout('main', 'aaaaaaa'), checkout('feat/b', 'bbbbbbb')],
    ['on different branches at one commit', checkout('main', 'aaaaaaa'), checkout('feat/b', 'aaaaaaa')],
    ['at different commits of one branch', checkout('main', 'aaaaaaa'), checkout('main', 'bbbbbbb')],
  ])('leaves the checkout out when the turns of the batch ran %s', (_label, first, second) => {
    expect(footerOf([prompt('x'), first, last('a'), prompt('y'), second])).toBe(FOOTER);
  });

  it('leaves the checkout out when a batch comes back to its first checkout', () => {
    expect(footerOf([prompt('x'), checkout('main', 'aaaaaaa'), prompt('y'), checkout('feat/b', 'bbbbbbb'), prompt('z'), checkout('main', 'aaaaaaa')])).toBe(FOOTER);
  });

  it('leaves the checkout out when one turn of the batch recorded none', () => {
    expect(footerOf([prompt('x'), last('a'), prompt('y'), checkout('feat/b', 'bbbbbbb')])).toBe(FOOTER);
    expect(footerOf([prompt('x'), checkout('feat/b', 'bbbbbbb'), last('a'), prompt('y')])).toBe(FOOTER);
  });

  it('leaves the checkout out when a turn without a prompt recorded none', () => {
    expect(footerOf([prompt('x'), checkout('main', 'abcdef1'), last('a'), edit('b.ts'), last('b')])).toBe(FOOTER);
  });

  it.each([
    ['at the end', []],
    ['before the next turn', [prompt('y'), checkout('main', 'aaaaaaa'), last('b')]],
  ])('keeps the checkout when a tool call is recorded after the answer, %s', (_where, rest) => {
    expect(footerOf([prompt('x'), checkout('main', 'aaaaaaa'), last('a'), edit('b.ts'), ...rest])).toBe('<sub>session 34567890 · claude-code · opus · main@aaaaaaa</sub>');
  });

  it('keeps the checkout when a turn without a prompt ran on it too', () => {
    expect(footerOf([prompt('x'), checkout('main', 'aaaaaaa'), last('a'), checkout('main', 'aaaaaaa'), last('b')])).toBe('<sub>session 34567890 · claude-code · opus · main@aaaaaaa</sub>');
  });

  it('leaves the checkout out when a turn without a prompt precedes the first one', () => {
    expect(footerOf([last('a'), prompt('y'), checkout('main', 'aaaaaaa')])).toBe(FOOTER);
  });

  it('leaves the checkout out when one turn recorded two checkouts', () => {
    expect(footerOf([prompt('x'), checkout('main', 'aaaaaaa'), checkout('feat/b', 'bbbbbbb')])).toBe(FOOTER);
  });

  it('leaves the checkout out when the only turn recorded none', () => {
    expect(footerOf([prompt('x'), last('a')])).toBe(FOOTER);
  });

  it('keeps the footer as it was when no turn of the batch has a checkout', () => {
    expect(footerOf([prompt('x')])).toBe(FOOTER);
  });

  it.each(['feat/memory-branch-recall', 'user@host/x', 'fix/token-refresh'])('writes a footer the recall reads back for %s', (branch) => {
    expect(checkoutOfBody(render([prompt('x'), checkout(branch, 'abcdef0')]))).toEqual({ branch, sha: 'abcdef0' });
  });
});

describe('renderDigest: the length of 変更', () => {
  const lineOf = (body: string): string => body.split('\n\n')[0] ?? '';

  it('keeps the line at 4000 characters by dropping the last names and counting them', () => {
    const line = lineOf(render(Array.from({ length: 20 }, (_, i) => edit(`${String(i).padStart(2, '0')}${'p'.repeat(298)}`))));
    expect(Array.from(line).length).toBeLessThanOrEqual(4000);
    expect(line).toContain('`12');
    expect(line).not.toContain('`13');
    expect(line.endsWith(' …（+7）')).toBe(true);
  });

  it('shows a name whose line is exactly 4000 characters', () => {
    const name = 'p'.repeat(3990);
    expect(lineOf(render([edit(name)]))).toBe(`**変更**: \`${name}\``);
  });

  it('shows only the overflow marker when a single name is past the cap', () => {
    expect(lineOf(render([edit('p'.repeat(4100))]))).toBe('**変更**: …（+1）');
  });

  it('closes a code block that 結果 leaves open, so the names are not swallowed', () => {
    const out = render([prompt('x'), edit('a.ts'), last('see\n````ts\nconst a = 1\n```')]);
    expect(out).toContain('const a = 1\n```\n````\n\n**変更**: `a.ts`\n\n<sub>');
  });
});

describe('digestOf', () => {
  it('gives the summarizer every section without the footer, and the prose alone', () => {
    const digest = digestOf([prompt('fix'), edit('src/a.ts'), command('ls'), last('done')], meta);
    expect(digest?.material).toBe(['**依頼**: fix', '**変更**: `src/a.ts`', '**実行**: `ls`', '**結果**: done'].join('\n\n'));
    expect(digest?.prose).toBe('**依頼**: fix\n\n**結果**: done');
    expect(digest?.footer).toBe(FOOTER);
  });

  it('cleans the commands given to the summarizer', () => {
    const material = digestOf([command(`curl -H ghp_${'a'.repeat(36)} /home/u/x`), last('done')], meta)?.material;
    expect(material).toBe('**実行**: `curl -H [redacted] ~/x`\n\n**結果**: done');
  });

  it('has no prose and no files when those sections are empty', () => {
    expect(digestOf([edit('a.ts')], meta)?.prose).toBeNull();
    expect(digestOf([prompt('x')], meta)?.files).toBeNull();
    expect(digestOf([last('hi')], meta)).toBeNull();
  });

  it('puts a replacement prose in front of the file names', () => {
    const digest = digestOf([prompt('x'), edit('a.ts')], meta);
    expect(digest === null ? '' : bodyOf(digest, '要約')).toBe(['要約', '**変更**: `a.ts`', FOOTER].join('\n\n'));
    expect(digest === null ? '' : bodyOf(digest, null)).toBe(['**変更**: `a.ts`', FOOTER].join('\n\n'));
  });

  it('caps the commands given to the summarizer at 10, deduped, and counts the rest', () => {
    const material = digestOf([prompt('x'), ...Array.from({ length: 12 }, (_, i) => command(`c${i}`)), command('c0')], meta)?.material;
    expect(material).toContain('`c9` …（+2）');
    expect(material).not.toContain('`c10`');
  });
});

describe('closeOpenFence', () => {
  it.each([
    ['plain text', 'plain text'],
    ['```\ncode\n```', '```\ncode\n```'],
    ['```ts\ncode', '```ts\ncode\n```'],
    ['~~~\ncode\n```', '~~~\ncode\n```\n~~~'],
    ['````\n```\n', '````\n```\n\n````'],
    ['   ```\nx', '   ```\nx\n   ```'],
    ['1. x\n\n   ```ts\n   a', '1. x\n\n   ```ts\n   a\n   ```'],
    ['a\n```ui\n{"root":"a","elem', 'a\n```ui\n{"root":"a","elem\n```'],
    ['- ```sh\n  ls\n  ```\n\nend', '- ```sh\n  ls\n  ```\n\nend'],
    ['1. ```bash\n   ls\n   ```\n2. b', '1. ```bash\n   ls\n   ```\n2. b'],
    ['- ```sh\n  ls', '- ```sh\n  ls\n  ```'],
    ['  10) ~~~\n      ls', '  10) ~~~\n      ls\n      ~~~'],
    ['* + ```sh\n    ls', '* + ```sh\n    ls\n    ```'],
    ['- ```sh\n  ls\n\nend', '- ```sh\n  ls\n\nend'],
    ['- ```sh\n  ls\n```ts\na', '- ```sh\n  ls\n```ts\na\n```'],
    ['- ```sh\n  ls\n- ```ts\n  a', '- ```sh\n  ls\n- ```ts\n  a\n  ```'],
    ['-```sh\nls', '-```sh\nls'],
    ['x- ```sh\n  ls', 'x- ```sh\n  ls'],
    ['-   ```sh\n    ls', '-   ```sh\n    ls\n    ```'],
    ['10. ```sh\n    ls\n    ```', '10. ```sh\n    ls\n    ```'],
    ['1. ```sh\n\u3000\u3000\u3000ls', '1. ```sh\n\u3000\u3000\u3000ls'],
    ['- ```sh\r\n\r\n  ls\r\n  ```\r\nend', '- ```sh\r\n\r\n  ls\r\n  ```\r\nend'],
    ['```ui x\n{', '```ui x\n{\n```'],
    ['```uix\n{', '```uix\n{\n```'],
    ['    ```\nx', '    ```\nx'],
    ['```\nx\n```  ', '```\nx\n```  '],
    ['```\nx\n``` y', '```\nx\n``` y\n```'],
    ['```\nx\n`````', '```\nx\n`````'],
    ['```a`b\nx', '```a`b\nx'],
    ['~~~a`b\nx', '~~~a`b\nx\n~~~'],
    ['~~~~\nx\n~~~', '~~~~\nx\n~~~\n~~~~'],
    ['~~~\nx\n~~~~', '~~~\nx\n~~~~'],
    ['```\nx\n   ```', '```\nx\n   ```'],
    ['```\nx\na ```', '```\nx\na ```\n```'],
  ])('closes %j as %j', (text, closed) => {
    expect(closeOpenFence(text)).toBe(closed);
  });

  it.each(['-    ', '-   ', '1.    '])('reads a line of %j without a fence in linear time', (marker) => {
    const lines = [14, 18, 300].map((count) => `${marker.repeat(count)}x`);

    lines.forEach((line) => expect(cpuTime(() => closeOpenFence(line))).toBeLessThan(LINEAR_MS));
  });
});

describe('isEmptyTurn', () => {
  it('is true with no events or only a short last message', () => {
    expect(isEmptyTurn([])).toBe(true);
    expect(isEmptyTurn([last('hi'), { kind: 'tool', name: 'Read' }])).toBe(true);
    expect(isEmptyTurn([last('hi'), { kind: 'checkout', branch: 'main', sha: '197a41e' }])).toBe(true);
    expect(renderDigest([last('hi')], meta)).toBeNull();
  });

  it('is false at 200 chars of last text and true at 199', () => {
    expect(isEmptyTurn([last('a'.repeat(199))])).toBe(true);
    expect(isEmptyTurn([last('a'.repeat(200))])).toBe(false);
  });

  it('judges only the last last event', () => {
    expect(isEmptyTurn([last('a'.repeat(300)), last('ok')])).toBe(true);
  });

  it.each([[prompt('x')], [edit('a.ts')]])('is false when a %o is present', (event) => {
    expect(isEmptyTurn([event, last('ok')])).toBe(false);
  });

  // A slash command or a task notification starts such a turn: its short answer is the only record of the work.
  it('is false for a command with an answer, however short', () => {
    expect(isEmptyTurn([command('pnpm deploy'), last('ok')])).toBe(false);
    expect(render([command('pnpm deploy'), last('デプロイしました')])).toBe(['**結果**: デプロイしました', FOOTER].join('\n\n'));
  });

  it.each([[[command('ls')]], [[command('ls'), last('')]], [[command('ls'), last(' \n')]]])('is true for a command without an answer: %j', (events) => {
    expect(isEmptyTurn(events)).toBe(true);
    expect(renderDigest(events, meta)).toBeNull();
  });
});

describe('renderDigest: home directory', () => {
  it('writes the home directory as ~ anywhere in the body', () => {
    const out = render([prompt('look at /home/u/a'), edit('/home/u'), last('done in /home/u/c')]);
    expect(out).not.toContain('/home/u');
    expect(out).toContain('~/a');
    expect(out).toContain('`~`');
    expect(out).toContain('done in ~/c');
  });

  it('leaves the body alone when the home directory is /', () => {
    expect(render([prompt('see /etc/a')], { ...meta, home: '/' })).toContain('see /etc/a');
  });
});

describe('repeatingProse', () => {
  const asked = `定期チェック。\n${'あ'.repeat(100)}😀${'い'.repeat(100)}`;
  const digest = (events: SpoolEvent[]) => digestOf(events, meta) ?? expect.unreachable();

  it('keeps the head of the request on one line, says which post holds it whole, and leaves the result as it is', () => {
    const events: SpoolEvent[] = [
      { kind: 'prompt', text: asked },
      { kind: 'last', text: '異常なし\n```\nok' },
    ];
    expect(repeatingProse(digest(events), { request: asked, no: 263 })).toBe(`**依頼**: 定期チェック。 ${'あ'.repeat(52)}…（全文はレス 263）\n\n**結果**: 異常なし\n\`\`\`\nok\n\`\`\``);
  });

  it('is the request alone in a turn without an answer', () => {
    expect(repeatingProse(digest([{ kind: 'prompt', text: asked }]), { request: asked, no: 7 })).toMatch(/（全文はレス 7）$/);
  });

  it('cuts between characters, not inside one', () => {
    const request = '😀'.repeat(121);
    expect(repeatingProse(digest([{ kind: 'prompt', text: request }]), { request, no: 1 })).toBe(`**依頼**: ${'😀'.repeat(60)}…（全文はレス 1）`);
  });
});

describe('the request a digest can repeat', () => {
  const requestOf = (events: SpoolEvent[]) => digestOf(events, meta)?.request;

  it('is the only prompt of the turn, cleaned as the board shows it', () => {
    expect(requestOf([{ kind: 'prompt', text: `${meta.home}/a を見て${'。'.repeat(120)}` }])).toBe(`~/a を見て${'。'.repeat(120)}`);
  });

  it('is null for a request short enough to repeat whole, for several prompts and for none', () => {
    expect(requestOf([{ kind: 'prompt', text: '😀'.repeat(120) }])).toBeNull();
    expect(requestOf([{ kind: 'prompt', text: '😀'.repeat(121) }])).toBe('😀'.repeat(121));
    expect(
      requestOf([
        { kind: 'prompt', text: 'a'.repeat(200) },
        { kind: 'prompt', text: 'b'.repeat(200) },
      ]),
    ).toBeNull();
    expect(requestOf([{ kind: 'edit', path: 'a.ts' }])).toBeNull();
  });
});

// The board checks a top-level `ui` fence as a chart and refuses the whole post when it is none (#257).
describe('a ui example in quoted text', () => {
  const answered = (text: string): string => renderDigest([{ kind: 'last', text: `${'長い答え。'.repeat(50)}\n${text}` }], meta) ?? '';

  it.each<[string, string, string]>([
    ['closed', '```ui\n{"root":"x"}\n```', '```text\n{"root":"x"}\n```'],
    ['cut off', '```ui\n{"root":"a","elem', '```text\n{"root":"a","elem\n```'],
    ['with tildes, spaces and CRLF', '  ~~~ ui \r\n{}\r\n  ~~~', '  ~~~text\r\n{}\r\n  ~~~'],
    ['with four tildes', '~~~~ui\n{}\n~~~~', '~~~~text\n{}\n~~~~'],
    ['two of them', '```ui\n{}\n```\n\n````\tui\n{}\n````', '```text\n{}\n```\n\n````text\n{}\n````'],
    ['spelled with a character reference', '```&#117;i\n{}\n```', '```text\n{}\n```'],
    ['shown inside another code block', '````md\n```ui\n{}\n```\n````', '````md\n```text\n{}\n```\n````'],
    ['after a list, a quote and an open tag', '- a\n\n> b\n\n<div>\n\n```ui\n{}\n```', '- a\n\n> b\n\n<div>\n\n```text\n{}\n```'],
  ])('%s is plain code, which the board accepts', (_name, text, shown) => {
    expect(answered(text)).toContain(shown);
    expect(findUIFences(answered(text))).toEqual([]);
  });

  it('is plain code in a request and in a summary too', () => {
    const body = renderDigest([{ kind: 'prompt', text: '直して\n```ui\n{}\n```' }], meta) ?? '';
    const digest = digestOf([{ kind: 'prompt', text: 'x' }], meta);
    expect(body).toContain('```text\n{}\n```');
    expect(digest === null ? '' : bodyOf(digest, '要約\n```ui\n{}\n```')).toContain('要約\n```text\n{}\n```');
  });

  it.each(['```uix\n{}\n```', '```ui x\n{}\n```', '```c++\nx\n```', '    ```ui\n{}', '```a\\`b` c', 'x ```ui'])('leaves other text as it is: %j', (text) => {
    expect(answered(text)).toContain(text);
  });
});
