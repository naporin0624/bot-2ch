import { ForbiddenError } from '@bot-2ch/domain/errors';
import { err, ok } from 'neverthrow';
import { describe, expect, it } from 'vitest';
import { checkOrigin, isWebSocketUpgrade } from './origin';

const request = (headers: Record<string, string>, url = 'https://bbs.example/ws/boards/news') => new Request(url, { headers });

describe('checkOrigin (the page must come from this host)', () => {
  it.each<{ name: string; headers: Record<string, string>; url?: string }>([
    { name: 'the same origin', headers: { origin: 'https://bbs.example' } },
    { name: 'the same origin with a port', headers: { origin: 'http://localhost:5173' }, url: 'http://localhost:5173/ws/threads/x' },
  ])('accepts $name', ({ headers, url }) => {
    const req = request(headers, url);
    expect(checkOrigin(req)).toEqual(ok(req));
  });

  it.each<{ name: string; headers: Record<string, string> }>([
    { name: 'no Origin', headers: {} },
    { name: 'another host', headers: { origin: 'https://evil.example' } },
    { name: 'another scheme', headers: { origin: 'http://bbs.example' } },
    { name: 'another port', headers: { origin: 'https://bbs.example:8443' } },
    { name: 'a null origin', headers: { origin: 'null' } },
  ])('refuses $name', ({ headers }) => {
    expect(checkOrigin(request(headers))).toEqual(err(new ForbiddenError('websocket origin')));
  });
});

describe('isWebSocketUpgrade', () => {
  it.each<{ upgrade: string | undefined; expected: boolean }>([
    { upgrade: 'websocket', expected: true },
    { upgrade: 'WebSocket', expected: true },
    { upgrade: 'h2c', expected: false },
    { upgrade: undefined, expected: false },
  ])('Upgrade: $upgrade → $expected', ({ upgrade, expected }) => {
    expect(isWebSocketUpgrade(request(upgrade === undefined ? {} : { upgrade }))).toBe(expected);
  });
});
