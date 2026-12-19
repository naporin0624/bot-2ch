import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DigestMeta } from './digest.ts';
import { runFlush } from './flush.ts';
import type { MCPClient } from './mcp.ts';
import { err } from './result.ts';
import { appendEvent, claim } from './spool.ts';

// Holds one fs call until released, to show that a flush does not settle before its files are in place:
// the hook process may exit as soon as runFlush or claim resolves.
const gate = vi.hoisted(() => ({ match: (_name: string, _target: string): boolean => false, release: (): void => undefined, wait: Promise.resolve() }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const held =
    <A extends unknown[], R>(name: string, call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (gate.match(name, String(args[1] ?? args[0]))) await gate.wait;
      return call(...args);
    };
  return { ...actual, rename: held('rename', actual.rename), utimes: held('utimes', (path: string, a: number, m: number) => actual.utimes(path, a, m)) };
});

const KEY = 'o/r';
let dataDir = '';
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'bot2ch-durable-'));
});
afterEach(() => {
  gate.match = () => false;
  gate.release();
  rmSync(dataDir, { recursive: true, force: true });
});

const holdWhen = (match: (name: string, target: string) => boolean): void => {
  gate.wait = new Promise((resolve) => {
    gate.release = resolve;
  });
  gate.match = match;
};
const tick = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 30));
};
const settles = <T>(promise: Promise<T>) => {
  const state = { done: false };
  const track = async (): Promise<T> => {
    const value = await promise;
    state.done = true;
    return value;
  };
  return { state, awaited: track() };
};
const spoolFiles = (): string[] => readdirSync(join(dataDir, 'spool')).sort();
const meta: DigestMeta = { sessionID: 's1', agent: 'claude-code', model: null, home: '/home/u' };

describe('a flush settles only after its files are in place', () => {
  it('runFlush waits for the failed batch to be parked', async () => {
    await appendEvent(dataDir, 's1', KEY, { kind: 'prompt', text: 'x' });
    const client: MCPClient = { call: async () => err({ kind: 'http', status: 403 }) };
    const cache = { get: () => ({ threadID: 'T1', part: 1 }), set: () => undefined, delete: () => undefined };
    holdWhen((name, target) => name === 'rename' && target.includes('pending-'));
    const run = settles(runFlush({ dataDir, sessionID: 's1', client, board: 'b', author: 'a', key: KEY, cache, meta, summarizer: 'none', run: async () => err({ kind: 'timeout' }), now: () => 1000 }));
    await tick();
    expect(run.state.done).toBe(false);
    gate.release();
    expect(await run.awaited).toEqual({ kind: 'failed' });
    expect(spoolFiles()).toEqual(['pending-964584196b5c2751-s1-1000.jsonl']);
  });

  it('claim waits for the claimed file to be stamped', async () => {
    await appendEvent(dataDir, 's1', KEY, { kind: 'prompt', text: 'x' });
    holdWhen((name) => name === 'utimes');
    const claimed = settles(claim(dataDir, 's1', KEY, () => 1000));
    await tick();
    expect(claimed.state.done).toBe(false);
    gate.release();
    expect((await claimed.awaited).ok).toBe(true);
  });

  it('claim waits for an unreadable batch to be put back', async () => {
    mkdirSync(join(dataDir, 'spool', 'session-964584196b5c2751-s1.jsonl'), { recursive: true });
    holdWhen((name, target) => name === 'rename' && target.includes('pending-'));
    const claimed = settles(claim(dataDir, 's1', KEY, () => 4));
    await tick();
    expect(claimed.state.done).toBe(false);
    gate.release();
    expect((await claimed.awaited).ok).toBe(false);
    expect(spoolFiles()).toEqual(['pending-964584196b5c2751-s1-4.jsonl']);
  });
});
