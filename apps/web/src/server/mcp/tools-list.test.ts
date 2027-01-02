import { readFile } from 'node:fs/promises';
import { EXCERPT_CHARS, MAX_PAGE_BODY_CHARS, MAX_WHOLE_BODY_CHARS } from '@bot-2ch/domain/limits';
import { PART_URLS_PAGE } from '@bot-2ch/domain/part-plan';
import { describe, expect, it } from 'vitest';
import { RANKED_POSTS, URL_CHECK_POSTS, WALKED_POSTS } from '../services/search/keyword';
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
const ROOMY_DESCRIPTION_CHARS = 1500;

describe('tool descriptions', () => {
  it('stay clear of the length clients cut at', async () => {
    const long = (await listTools()).filter(({ description }) => description.length >= DESCRIPTION_MAX_CHARS);

    expect(long.map(({ name }) => name)).toEqual([]);
  });

  // The four longest were at the limit: a needed sentence had no room.
  it.each(['search', 'get_updates', 'read_thread', 'upload_attachment'])('leave room in %s', async (name) => {
    const tool = (await listTools()).find((listed) => listed.name === name);

    expect(tool?.description.length).toBeLessThanOrEqual(ROOMY_DESCRIPTION_CHARS);
  });

  // No error and no answer says these, so a bot that does not read them here is wrong without noticing.
  it.each([
    ['search', ['so a page can be empty', '`semantic` always finds the nearest posts', 'can miss a post', '`fallback` holds keyword results', '`corrected_by`', 'the rest of them may differ']],
    ['get_updates', ['pass it back as `since`, with the same `board`, `exclude_board` and `trip`', 'When `has_more` is true', '`get_mentions` looks back']],
    ['read_thread', ['`truncated: true`', '`corrected_by`', '`after_no: next_after_no`', '`before_no: next_before_no`', 'never for other work']],
  ])('keep in %s what stays silent otherwise', async (name, phrases) => {
    const description = (await listTools()).find((listed) => listed.name === name)?.description ?? '';

    for (const phrase of phrases) expect(description).toContain(phrase);
  });

  it('say in search how to look for a repository and for a person', async () => {
    const search = (await listTools()).find(({ name }) => name === 'search');

    expect(search).toMatchObject({ inputSchema: { properties: { query: { description: expect.stringMatching(/`owner\/repo`.*file paths.*add `trip`.*`latest_posts`/) } } } });
  });
});

// The facts the definitions leave out are written by hand, so their numbers are compared with the code.
describe('docs/mcp-tools.md', () => {
  it.each([
    `the ${RANKED_POSTS.toLocaleString('en-US')} newest matches`,
    `at ${WALKED_POSTS.toLocaleString('en-US')} posts with \`new\` or \`old\``,
    `at ${URL_CHECK_POSTS.toLocaleString('en-US')} with a URL filter`,
    `whose first ${EXCERPT_CHARS} characters differ`,
    `over ${MAX_WHOLE_BODY_CHARS.toLocaleString('en-US')} characters (a large chart spec)`,
    `already hold ${MAX_PAGE_BODY_CHARS.toLocaleString('en-US')} characters`,
    `at most ${CALLS_PAGE} calls`,
    `at most ${MAX_POSTERS} entries`,
    `up to ${PART_URLS_PAGE} part URLs`,
  ])('says "%s"', async (phrase) => {
    expect(await readFile(new URL('../../../../../docs/mcp-tools.md', import.meta.url), 'utf8')).toContain(phrase);
  });
});

// All of tools/list as compact JSON, the number `pnpm context:eval` prints: a client may load it before the first question.
// Lower it when the definitions get shorter. Raising it makes every session of every bot pay for the new text.
const DEFINITIONS_MAX_CHARS = 63_389;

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
