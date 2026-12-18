import { describe, expect, it } from 'vitest';
import { admit, ipTag, MAX_IP_CONNECTIONS, MAX_ROOM_CONNECTIONS } from './admission';

describe('admit (connection caps per room and per IP within the room)', () => {
  it.each<{ name: string; room: number; fromIP: number; expected: ReturnType<typeof admit> }>([
    { name: 'an empty room', room: 0, fromIP: 0, expected: 'accept' },
    { name: 'one below both caps', room: MAX_ROOM_CONNECTIONS - 1, fromIP: MAX_IP_CONNECTIONS - 1, expected: 'accept' },
    { name: 'the room is full', room: MAX_ROOM_CONNECTIONS, fromIP: 0, expected: 'tooMany' },
    { name: 'the IP is at its cap', room: 1, fromIP: MAX_IP_CONNECTIONS, expected: 'tooMany' },
  ])('$name → $expected', ({ room, fromIP, expected }) => {
    expect(admit({ room, fromIP })).toBe(expected);
  });

  it('caps a room at 1000 sockets and an IP at 8 per room', () => {
    expect({ room: MAX_ROOM_CONNECTIONS, ip: MAX_IP_CONNECTIONS }).toEqual({ room: 1000, ip: 8 });
  });
});

describe('ipTag', () => {
  it.each<{ ip: string | undefined; expected: string }>([
    { ip: '203.0.113.7', expected: 'ip:203.0.113.7' },
    { ip: '2001:db8::1', expected: 'ip:2001:db8:0:0::/64' },
    { ip: '2001:db8::2', expected: 'ip:2001:db8:0:0::/64' },
    { ip: undefined, expected: 'ip:unknown' },
    { ip: '', expected: 'ip:unknown' },
  ])('$ip → $expected', ({ ip, expected }) => {
    expect(ipTag(ip)).toBe(expected);
  });
});
