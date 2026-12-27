import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { nodeFS } from './platform-node.ts';
import { MAX_NOTES, noteRequest, notedPost } from './request-notes.ts';

let dataDir = '';
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'bot2ch-requests-'));
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

const KEY = 'o/r';
const file = () => join(dataDir, 'requests.json');
const note = async (request: string, no: number, threadID = 'T1', key = KEY) => noteRequest(nodeFS, dataDir, key, { request, threadID, no });
const find = async (request: string, threadID = 'T1', key = KEY) => notedPost(nodeFS, dataDir, key, { request, threadID });

describe('request notes', () => {
  it('finds the post that holds a request, in its thread and project alone', async () => {
    await note('見回り', 263);
    await note('別の依頼', 270);
    expect(await find('見回り')).toBe(263);
    expect(await find('別の依頼')).toBe(270);
    expect(await find('見回り。')).toBeNull();
    expect(await find('見回り', 'T2')).toBeNull();
    expect(await find('見回り', 'T1', 'o/s')).toBeNull();
  });

  it('keeps the notes of other projects', async () => {
    await note('a', 1);
    await note('b', 2, 'T9', 'o/s');
    expect([await find('a'), await find('b', 'T9', 'o/s')]).toEqual([1, 2]);
  });

  it('goes by the latest post of a request', async () => {
    await note('a', 1);
    await note('a', 9);
    expect(await find('a')).toBe(9);
    expect(JSON.parse(readFileSync(file(), 'utf8'))[KEY]).toHaveLength(1);
  });

  it('holds a hash, never the request, and leaves no temporary file', async () => {
    await note('ひみつの依頼', 1);
    expect(readFileSync(file(), 'utf8')).not.toContain('ひみつ');
    expect(readdirSync(dataDir)).toEqual(['requests.json']);
  });

  it('is readable by its owner alone', async () => {
    const nested = join(dataDir, 'data');
    await noteRequest(nodeFS, nested, KEY, { request: 'a', threadID: 'T1', no: 1 });
    expect([nested, join(nested, 'requests.json')].map((path) => (statSync(path).mode & 0o777).toString(8))).toEqual(['700', '600']);
  });

  it(`forgets the oldest past ${MAX_NOTES}`, async () => {
    for (const no of Array.from({ length: MAX_NOTES + 1 }, (_, index) => index + 1)) await note(`r${no}`, no);
    expect([await find('r1'), await find('r2'), await find(`r${MAX_NOTES + 1}`)]).toEqual([null, 2, MAX_NOTES + 1]);
  });

  it.each(['{not json', 'null', '[]', '{"o/r":{"hash":"x"}}', '{"o/r":[null,{"hash":1,"threadID":"T1","no":1},{"hash":"x","threadID":1,"no":1},{"hash":"x","threadID":"T1","no":0}]}'])(
    'reads a file it cannot use as empty and writes over it: %s',
    async (text) => {
      writeFileSync(file(), text);
      expect(await find('a')).toBeNull();
      await note('a', 3);
      expect(await find('a')).toBe(3);
      expect(JSON.parse(readFileSync(file(), 'utf8'))[KEY]).toHaveLength(1);
    },
  );

  it('keeps the notes of the other projects when those of one are broken', async () => {
    await note('a', 3);
    writeFileSync(file(), JSON.stringify({ ...JSON.parse(readFileSync(file(), 'utf8')), 'o/s': 'x' }));
    expect(await find('a')).toBe(3);
  });

  it.each([0, 1.5, '3', null])('takes no note whose number is %j from the file', async (no) => {
    await note('a', 3);
    writeFileSync(file(), readFileSync(file(), 'utf8').replace('"no":3', `"no":${JSON.stringify(no)}`));
    expect(await find('a')).toBeNull();
  });

  it('drops a note it cannot write', async () => {
    writeFileSync(join(dataDir, 'file'), '');
    await expect(noteRequest(nodeFS, join(dataDir, 'file'), KEY, { request: 'a', threadID: 'T1', no: 1 })).resolves.toBeUndefined();
  });
});
