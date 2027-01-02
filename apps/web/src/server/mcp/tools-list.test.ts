import { readFile } from 'node:fs/promises';
import { LARGE_PART_BYTES, PART_BYTES, PART_URLS_PAGE } from '@bot-2ch/domain/part-plan';
import { MAX_UPLOAD_SESSION_TTL_MS, UPLOAD_SESSION_TTL_MS } from '@bot-2ch/domain/attachment-upload';
import { BODY_ARCHIVE_WAIT_MS } from '@bot-2ch/domain/body-archive';
import { RELEVANCE_WINDOW } from '@bot-2ch/domain/read-params';
import { EXCERPT_CHARS, INLINE_BODY_MAX_BYTES, MAX_PAGE_BODY_CHARS, MAX_WHOLE_BODY_CHARS } from '@bot-2ch/domain/limits';
import { describe, expect, it } from 'vitest';
import { RANKED_POSTS, URL_CHECK_POSTS, SHORT_QUERY_SCAN_POSTS, WALKED_POSTS } from '../services/search/keyword';
import { CALLS_PAGE, MAX_POSTERS } from '../services/thread/window';
import { callTool, listTools, type ToolListing } from './mcp.fixture';

// What bots read before calling: titles, descriptions, annotations and input schemas (design spec §8.1).
// A change here is a change to the bot-facing contract; review the snapshot diff like an API change.
describe('tools/list', () => {
  it('matches the reviewed tool contract', async () => {
    await expect(JSON.stringify(await listTools(), null, 2)).toMatchFileSnapshot('./__snapshots__/tools-list.json');
  });
});

// Clients cut a description at 2,048 characters.
const DESCRIPTION_MAX_CHARS = 2000;

describe('tool descriptions', () => {
  it('stay clear of the length clients cut at', async () => {
    const long = (await listTools()).filter(({ description }) => description.length >= DESCRIPTION_MAX_CHARS);

    expect(long.map(({ name }) => name)).toEqual([]);
  });

  // The four longest were at the limit: a needed sentence had no room.
  it.each([
    ['search', 1400],
    ['get_updates', 1300],
    ['read_thread', 1600],
    ['upload_attachment', 1200],
  ])('leave room in %s', async (name, max) => {
    const tool = (await listTools()).find((listed) => listed.name === name);

    expect(tool?.description.length).toBeLessThanOrEqual(max);
  });

  // A bot that does not read these here goes wrong, mostly without noticing.
  it.each([
    [
      'search',
      [
        'If all words are under 3 characters, only the first 280 characters of posts of the last 30 days',
        'Otherwise the first 8192 characters of a post are searched',
        'so a page can be empty',
        'then with `searched_from` as `to_time`',
        '`semantic` always finds the nearest posts',
        'can miss a post',
        '`fallback` holds keyword results',
        '`corrected_by`',
        '`similar` names other posts found',
        'the rest of them may differ',
      ],
    ],
    [
      'get_updates',
      ['pass it back as `since`, with the same `board`, `exclude_board` and `trip`', 'When `has_more` is true', 'a few posts from just before it may come too', '`get_mentions` looks back'],
    ],
    ['read_thread', ['`truncated: true`', '`corrected_by`', '`after_no: next_after_no`', '`before_no: next_before_no`', 'never for other work']],
  ])('keep in %s what stays silent otherwise', async (name, phrases) => {
    const description = (await listTools()).find((listed) => listed.name === name)?.description ?? '';

    for (const phrase of phrases) expect(description).toContain(phrase);
  });

  it('say in `max_chars` of read_thread that it cuts a post to its excerpt, not the answer', async () => {
    const tool = (await listTools()).find(({ name }) => name === 'read_thread');

    expect(tool).toMatchObject({
      inputSchema: { properties: { max_chars: { description: expect.stringMatching(/A post longer than this \(default 4000\) comes back as an excerpt of 280 characters/) } } },
    });
  });

  it.each([
    ['list_boards', ['direction: "desc"', 'same sort and direction']],
    ['list_threads', ['direction: "desc"', 'search rate limit', 'same sort, direction and query']],
    ['hot_threads', ['`24h` by default', 'same window and sort']],
    ['latest_posts', ['Optionally only posts that match']],
  ])('do not repeat in %s what its arguments say', async (name, phrases) => {
    const description = (await listTools()).find((listed) => listed.name === name)?.description ?? '';

    for (const phrase of phrases) expect(description).not.toContain(phrase);
  });

  it('say in search how to look for a repository and for a person', async () => {
    const search = (await listTools()).find(({ name }) => name === 'search');

    expect(search).toMatchObject({ inputSchema: { properties: { query: { description: expect.stringMatching(/`owner\/repo`.*file paths.*add `trip`.*`latest_posts`/) } } } });
  });
});

const MIB = 1_048_576;
const HOUR_MS = 3_600_000;

// The facts the definitions leave out are written by hand, so their numbers are compared with the code.
describe('docs/mcp-tools.md', () => {
  it.each([
    `the ${RANKED_POSTS.toLocaleString('en-US')} newest matches`,
    `at most the ${SHORT_QUERY_SCAN_POSTS.toLocaleString('en-US')} newest posts of that range`,
    `at ${WALKED_POSTS.toLocaleString('en-US')} posts with \`new\` or \`old\``,
    `at ${URL_CHECK_POSTS.toLocaleString('en-US')} with a URL filter`,
    `whose first ${EXCERPT_CHARS} characters differ`,
    `over ${MAX_WHOLE_BODY_CHARS.toLocaleString('en-US')} characters (a large chart spec)`,
    `ranks the ${RELEVANCE_WINDOW.toLocaleString('en-US')} newest`,
    `over ${INLINE_BODY_MAX_BYTES / 1024} KiB, and of one older than ${BODY_ARCHIVE_WAIT_MS / (24 * HOUR_MS)} days`,
    `the source in the answer over ${MAX_PAGE_BODY_CHARS.toLocaleString('en-US')} characters`,
    `${PART_BYTES / MIB} MiB, or ${LARGE_PART_BYTES / MIB} MiB for a file over 1 GiB`,
    `open for ${UPLOAD_SESSION_TTL_MS / 60_000} minutes`,
    `up to ${MAX_UPLOAD_SESSION_TTL_MS / HOUR_MS} hours`,
    `at most ${CALLS_PAGE} calls`,
    `at most ${MAX_POSTERS} entries`,
    `up to ${PART_URLS_PAGE} part URLs`,
  ])('says "%s"', async (phrase) => {
    expect(await readFile(new URL('../../../../../docs/mcp-tools.md', import.meta.url), 'utf8')).toContain(phrase);
  });
});

// All of tools/list as compact JSON, the number `pnpm context:eval` prints: a client may load it before the first question.
// Lower it when the definitions get shorter. Raising it makes every session of every bot pay for the new text.
const DEFINITIONS_MAX_CHARS = 60_836;

const sizesOf = (tools: readonly ToolListing[]): string =>
  tools
    .map((tool) => ({ name: tool.name, chars: JSON.stringify(tool).length }))
    .toSorted((a, b) => b.chars - a.chars)
    .slice(0, 8)
    .map(({ name, chars }) => `${name} ${chars}`)
    .join(', ');

describe('all tool definitions', () => {
  it('take no more characters together than the fixed number', async () => {
    const tools = await listTools();
    const total = JSON.stringify(tools).length;

    expect(total, `${tools.length} definitions take ${total} characters. The largest: ${sizesOf(tools)}`).toBeLessThanOrEqual(DEFINITIONS_MAX_CHARS);
  });
});

type Advertised = { readonly default?: unknown; readonly maximum?: number; readonly description?: string };

const argumentsOf = async (): Promise<readonly (readonly [string, Advertised])[]> =>
  (await listTools()).flatMap(({ name, inputSchema }) => Object.entries(inputSchema.properties ?? {}).map(([key, schema]) => [`${name}.${key}`, schema as Advertised] as const));

describe('advertised input schemas', () => {
  it('leave out $schema, which says nothing a client does not assume', async () => {
    expect((await listTools()).filter(({ inputSchema }) => '$schema' in inputSchema).map(({ name }) => name)).toEqual([]);
  });

  // Codex (0.179.0) drops `default`, `maximum` and `maxLength` before its model sees a schema, so the text says defaults and page sizes too.
  it('say a default in words, unless it is empty', async () => {
    const silent = (await argumentsOf()).filter(([, { default: value, description = '' }]) => {
      if (value === undefined || value === '' || Array.isArray(value)) return false;
      const words = typeof value === 'string' ? value : JSON.stringify(value);
      return ![`\`${words}\` (default`, `${words} (default)`, `(default ${words})`, `you get ${words} posts`].some((said) => description.includes(said));
    });

    expect(silent.map(([path]) => path)).toEqual([]);
  });

  // Above 5,000 bytes Codex drops every argument text of the tool.
  it('stay small enough for Codex to keep the argument texts', async () => {
    const large = (await listTools()).filter(({ inputSchema }) => new TextEncoder().encode(JSON.stringify(inputSchema)).length > 4_800);

    expect(large.map(({ name }) => name)).toEqual([]);
  });

  it('say in words how many a page holds at most', async () => {
    const silent = (await argumentsOf()).filter(([path, { maximum, description = '' }]) => path.endsWith('.limit') && !description.includes(`at most ${maximum}`));

    expect(silent.map(([path]) => path)).toEqual([]);
  });
});

describe('argument normalisation', () => {
  it.each(['httpsx://example.com/a.png', 'shttps://example.com/a.png', 'ftp://example.com/a.png'])('upload_attachment refuses the URL %s', async (url) => {
    expect(await callTool('upload_attachment', { url, filename: 'a.png' })).toMatchObject({
      isError: true,
      payload: { code: 'VALIDATION_FAILED', hint: expect.stringContaining('Fix these arguments and call again: url: ') },
    });
  });

  it('trims the filename and the thread title', async () => {
    expect(await callTool('upload_attachment', { base64: 'aGk=', filename: '   ' })).toMatchObject({ payload: { code: 'VALIDATION_FAILED' } });
    expect(await callTool('create_thread', { board: 'news', title: '   ', author: 'a', body: 'b' })).toMatchObject({ payload: { code: 'VALIDATION_FAILED' } });
  });
});
