import { describe, expect, it } from 'vitest';
import { admit, MAX_CLIENT_CONNECTIONS, MAX_ROOM_CONNECTIONS, MAX_TAG_LENGTH, ROOM_TAG_HEADER, roomTag, UNVERIFIED_TAG, withRoomTag } from './admission';

describe('admit (connection caps per room and per client within the room)', () => {
  it.each<{ name: string; room: number; fromClient: number; expected: ReturnType<typeof admit> }>([
    { name: 'an empty room', room: 0, fromClient: 0, expected: 'accept' },
    { name: 'one below both caps', room: MAX_ROOM_CONNECTIONS - 1, fromClient: MAX_CLIENT_CONNECTIONS - 1, expected: 'accept' },
    { name: 'the room is full', room: MAX_ROOM_CONNECTIONS, fromClient: 0, expected: 'tooMany' },
    { name: 'the client is at its cap', room: 1, fromClient: MAX_CLIENT_CONNECTIONS, expected: 'tooMany' },
  ])('$name → $expected', ({ room, fromClient, expected }) => {
    expect(admit({ room, fromClient })).toBe(expected);
  });

  it('caps a room at 1000 sockets and a client at 8 per room', () => {
    expect({ room: MAX_ROOM_CONNECTIONS, client: MAX_CLIENT_CONNECTIONS }).toEqual({ room: 1000, client: 8 });
  });
});

describe('roomTag: the hibernation tag the room counts a client by', () => {
  const long = `ws:${'a'.repeat(300)}`;

  it.each<{ name: string; header: string | null; expected: string }>([
    { name: 'the principal key the service set', header: 'ws:alice@example.com', expected: 'ws:alice@example.com' },
    { name: 'the development bucket', header: 'ws:dev', expected: 'ws:dev' },
    { name: 'no header: one shared bucket, never uncapped', header: null, expected: 'ws:unverified' },
    { name: 'an empty header: the same shared bucket', header: '', expected: 'ws:unverified' },
    { name: 'a header over the tag limit did not come from the service: the shared bucket', header: long, expected: 'ws:unverified' },
    { name: 'a key exactly at the limit is kept', header: long.slice(0, 256), expected: long.slice(0, 256) },
  ])('$name', ({ header, expected }) => {
    expect(roomTag(header)).toBe(expected);
  });

  it('uses the runtime limits', () => {
    expect({ max: MAX_TAG_LENGTH, unverified: UNVERIFIED_TAG }).toEqual({ max: 256, unverified: 'ws:unverified' });
  });
});

describe('withRoomTag: the request forwarded to the room', () => {
  it('carries the key and replaces one the client sent', async () => {
    const request = new Request('https://bbs.example/ws/threads/x', { headers: { upgrade: 'websocket', [ROOM_TAG_HEADER]: 'ws:someone-else' } });

    const forwarded = await withRoomTag(request, 'ws:alice@example.com');

    expect(forwarded.headers.get(ROOM_TAG_HEADER)).toBe('ws:alice@example.com');
    expect(forwarded.headers.get('upgrade')).toBe('websocket');
    expect(forwarded.url).toBe(request.url);
    expect(request.headers.get(ROOM_TAG_HEADER)).toBe('ws:someone-else');
  });

  it.each<{ name: string; key: string; expected: string }>([
    { name: 'keeps an ASCII key as it is', key: 'ws:alice+bot@example.com', expected: 'ws:alice+bot@example.com' },
    { name: 'percent-encodes the UTF-8 bytes of a non-ASCII principal (a header carries bytes only)', key: 'ws:ユ@example.com', expected: 'ws:%E3%83%A6@example.com' },
    { name: 'encodes % itself, so an encoded key cannot collide with a raw one', key: 'ws:a%41', expected: 'ws:a%2541' },
    { name: 'encodes spaces and control characters', key: 'ws:a b\u0001', expected: 'ws:a%20b%01' },
    { name: 'keeps the first and last printable ASCII characters', key: 'ws:!~', expected: 'ws:!~' },
    { name: 'encodes DEL, just past printable ASCII', key: 'ws:\u007f', expected: 'ws:%7F' },
    { name: 'pads a low byte to two hex digits', key: 'ws:\t', expected: 'ws:%09' },
  ])('$name', async ({ key, expected }) => {
    const forwarded = await withRoomTag(new Request('https://bbs.example/ws/threads/x'), key);

    expect(forwarded.headers.get(ROOM_TAG_HEADER)).toBe(expected);
  });

  const tagOf = async (key: string): Promise<string | null> => (await withRoomTag(new Request('https://bbs.example/ws/threads/x'), key)).headers.get(ROOM_TAG_HEADER);
  const shared = `ws:${'a'.repeat(300)}`;

  it.each<{ name: string; key: string; expected: string }>([
    { name: 'keeps an encoded key exactly at the tag limit', key: `ws:${'b'.repeat(253)}`, expected: `ws:${'b'.repeat(253)}` },
    {
      name: 'hashes an encoded key one past the limit to a fixed-length tag',
      key: `ws:${'b'.repeat(254)}`,
      expected: 'ws:sha256:db70831f3f039637fc252a9ad8d6218378fc80248e38f0d2f95a11c812f44116',
    },
  ])('$name', async ({ key, expected }) => {
    expect(await tagOf(key)).toBe(expected);
  });

  it('gives two long principals sharing a long prefix different tags that fit the limit', async () => {
    const [first, second] = [await tagOf(`${shared}x`), await tagOf(`${shared}y`)];

    expect(first).not.toBe(second);
    expect(first?.length).toBeLessThanOrEqual(MAX_TAG_LENGTH);
    expect(roomTag(first)).toBe(first);
  });

  it('measures the limit on the encoded key: a non-ASCII key under 256 characters but over 256 bytes is hashed', async () => {
    expect(await tagOf(`ws:${'ユ'.repeat(90)}`)).toMatch(/^ws:sha256:[0-9a-f]{64}$/);
  });

  it('names an internal header', () => {
    expect(ROOM_TAG_HEADER).toBe('x-bot2ch-room-tag');
  });
});
