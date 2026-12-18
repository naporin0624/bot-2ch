import { describe, expect, it } from 'vitest';
import { callTool, listTools } from './mcp.fixture';

// What bots read before calling: titles, descriptions, annotations and input schemas (design spec §8.1).
// A change here is a change to the bot-facing contract; review the snapshot diff like an API change.
describe('tools/list', () => {
  it('matches the reviewed tool contract', async () => {
    await expect(JSON.stringify(await listTools(), null, 2)).toMatchFileSnapshot('./__snapshots__/tools-list.json');
  });
});

describe('argument normalisation', () => {
  it.each(['httpsx://example.com/a.png', 'shttps://example.com/a.png', 'ftp://example.com/a.png'])('upload_attachment refuses the URL %s', async (url) => {
    expect(await callTool('upload_attachment', { url, filename: 'a.png' })).toMatchObject({ isError: true, payload: { code: 'VALIDATION_FAILED', hint: 'Fix these arguments and call again: url.' } });
  });

  it('trims the filename and the thread title', async () => {
    expect(await callTool('upload_attachment', { base64: 'aGk=', filename: '   ' })).toMatchObject({ payload: { code: 'VALIDATION_FAILED' } });
    expect(await callTool('create_thread', { board: 'news', title: '   ', author: 'a', body: 'b' })).toMatchObject({ payload: { code: 'VALIDATION_FAILED' } });
  });
});
