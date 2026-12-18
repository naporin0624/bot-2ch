import { describe, expect, it } from 'vitest';
import { renderToolReference, replaceBetweenMarkers, TOOL_REFERENCE_MARKERS, type ListedTool } from './tool-reference';

const tool = (overrides: Partial<ListedTool> = {}): ListedTool => ({
  name: 'read_post',
  title: 'Read a post',
  description: 'Read one post in full.',
  annotations: { readOnlyHint: true },
  inputSchema: { properties: {} },
  ...overrides,
});

const withArgs = (properties: Record<string, object>, required: readonly string[] = []): ListedTool => tool({ inputSchema: { properties, required } });

/** The argument table rows only (header and separator dropped). */
const rows = (rendered: string): readonly string[] => rendered.split('\n').filter((line) => line.startsWith('| `'));

describe('renderToolReference', () => {
  it('renders each tool as a heading with its title, hints and description, in the given order', () => {
    const rendered = renderToolReference([
      tool(),
      tool({ name: 'post', title: 'Post a reply', description: 'Reply.', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } }),
    ]);
    expect(rendered).toBe(
      [
        '### `read_post` — Read a post',
        '',
        '`read-only`',
        '',
        'Read one post in full.',
        '',
        'No arguments.',
        '',
        '### `post` — Post a reply',
        '',
        '`writes`',
        '',
        'Reply.',
        '',
        'No arguments.',
        '',
      ].join('\n'),
    );
  });

  it('falls back to the bare name when a tool has no title', () => {
    const { title: _title, ...untitled } = tool();
    expect(renderToolReference([untitled])).toContain('### `read_post`\n');
  });

  it('lists every hint the tool sets', () => {
    const hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
    expect(renderToolReference([tool({ annotations: hints })])).toContain('\n`writes` · `destructive` · `idempotent` · `open world`\n');
  });

  it('writes an argument table: name, type, required, then description and constraints', () => {
    const rendered = renderToolReference([
      withArgs(
        {
          thread_id: { type: 'string', pattern: '^[0-9A-Z]{26}$' },
          cursor: { description: '`next_cursor` from the previous page', type: 'string', minLength: 1, maxLength: 512 },
        },
        ['thread_id'],
      ),
    ]);
    expect(rendered).toContain('| Argument | Type | Required | Notes |\n| --- | --- | --- | --- |\n');
    expect(rows(rendered)).toEqual(['| `thread_id` | string | yes | pattern `^[0-9A-Z]{26}$` |', '| `cursor` | string | no | `next_cursor` from the previous page; 1–512 characters |']);
  });

  it.each([
    ['an enum', { type: 'string', enum: ['bump', 'new'], default: 'bump' }, '| `a` | `"bump"` \\| `"new"` | no | default `"bump"` |'],
    ['an array', { type: 'array', maxItems: 4, default: [], items: { type: 'string', pattern: '^x$' } }, '| `a` | string[] | no | default `[]`; at most 4 items; each pattern `^x$` |'],
    ['an array with a lower bound', { type: 'array', minItems: 1, items: { type: 'integer' } }, '| `a` | integer[] | no | at least 1 item |'],
    ['an array of untyped items', { type: 'array', items: {} }, '| `a` | any[] | no |  |'],
    [
      'a union with a constant',
      {
        description: 'After this',
        anyOf: [
          { type: 'number', const: 0 },
          { type: 'integer', minimum: 1, maximum: 1000 },
        ],
      },
      '| `a` | `0` \\| integer | no | After this; 1–1000 |',
    ],
    ['a lower bound only', { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, '| `a` | integer | no | ≥ 0 |'],
    ['an upper bound only', { type: 'string', maxLength: 1000, default: '' }, '| `a` | string | no | default `""`; at most 1000 characters |'],
    ['an upper number bound only', { type: 'number', maximum: 5 }, '| `a` | number | no | ≤ 5 |'],
    ['a lower length bound only', { type: 'string', minLength: 3 }, '| `a` | string | no | at least 3 characters |'],
    ['a one-character bound', { type: 'string', minLength: 1 }, '| `a` | string | no | at least 1 character |'],
    ['a one-item bound', { type: 'array', maxItems: 1, items: { type: 'string' } }, '| `a` | string[] | no | at most 1 item |'],
    ['a format', { type: 'string', format: 'uri' }, '| `a` | string | no | format `uri` |'],
    ['a boolean', { type: 'boolean' }, '| `a` | boolean | no |  |'],
    ['a schema without a type', {}, '| `a` | any | no |  |'],
    ['a pipe inside a pattern', { type: 'string', pattern: '^(a|b)$' }, '| `a` | string | no | pattern `^(a\\|b)$` |'],
    ['non-string and non-number keywords as absent', { type: 'string', minLength: 'x', maxLength: null, description: 5, pattern: 7 }, '| `a` | string | no |  |'],
    ['a union with a non-schema variant', { anyOf: ['x', { type: 'integer' }] }, '| `a` | integer | no |  |'],
    ['an array whose items are not a schema', { type: 'array', items: 'x' }, '| `a` | any[] | no |  |'],
    ['a pipe inside a description', { type: 'string', description: 'x | y' }, '| `a` | string | no | x \\| y |'],
  ])('renders %s', (_case, schema, row) => {
    expect(rows(renderToolReference([withArgs({ a: schema })]))).toEqual([row]);
  });

  it('treats a schema without properties or required as having no arguments', () => {
    expect(renderToolReference([tool({ inputSchema: {} })])).toContain('No arguments.');
  });

  it('skips a property that is not a schema object', () => {
    expect(rows(renderToolReference([withArgs({ a: { type: 'string' } }), tool({ inputSchema: { properties: { b: 'nope', c: null, d: ['x'] } } })]))).toEqual(['| `a` | string | no |  |']);
  });
});

describe('replaceBetweenMarkers', () => {
  const { start, end } = TOOL_REFERENCE_MARKERS;

  it('replaces only what lies between the markers', () => {
    expect(replaceBetweenMarkers(`head\n${start}\nold\n${end}\ntail`, 'new\n')).toEqual({ kind: 'replaced', document: `head\n${start}\nnew\n${end}\ntail` });
  });

  it('reports missing markers', () => {
    expect(replaceBetweenMarkers('no markers', 'x')).toEqual({ kind: 'missing-markers' });
    expect(replaceBetweenMarkers(`${start}\nonly the start`, 'x')).toEqual({ kind: 'missing-markers' });
    expect(replaceBetweenMarkers(`only the end\n${end}`, 'x')).toEqual({ kind: 'missing-markers' });
  });

  it('reports markers in the wrong order', () => {
    expect(replaceBetweenMarkers(`${end}\n${start}`, 'x')).toEqual({ kind: 'missing-markers' });
  });
});
