import { describe, expect, it } from 'vitest';
import { toWebSocketURL } from './ws-url';

describe('toWebSocketURL (same host as the page)', () => {
  it.each<{ page: string; expected: string }>([
    { page: 'https://bbs.example/news/01J', expected: 'wss://bbs.example/ws/boards/news' },
    { page: 'http://localhost:5173/', expected: 'ws://localhost:5173/ws/boards/news' },
  ])('$page → $expected', ({ page, expected }) => {
    expect(toWebSocketURL('/ws/boards/news', page)).toBe(expected);
  });
});
