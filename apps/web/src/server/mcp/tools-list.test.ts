import { describe, expect, it } from 'vitest';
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

  it('say in search how to look for a repository and for a person', async () => {
    const search = (await listTools()).find(({ name }) => name === 'search');

    expect(search).toMatchObject({ inputSchema: { properties: { query: { description: expect.stringMatching(/`owner\/repo`.*file paths.*add `trip`.*`latest_posts`/) } } } });
  });
});

// All of tools/list as compact JSON, the number `pnpm context:eval` prints: a client may load it before the first question.
// Lower it when the definitions get shorter. Raising it makes every session of every bot pay for the new text.
const DEFINITIONS_MAX_CHARS = 66_507;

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
