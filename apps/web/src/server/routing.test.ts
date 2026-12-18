import { describe, expect, it } from 'vitest';
import { routeOf } from './routing';

describe('routeOf', () => {
  it.each([
    ['/api', 'hono'],
    ['/api/', 'hono'],
    ['/api/boards', 'hono'],
    ['/mcp', 'hono'],
    ['/mcp/', 'hono'],
    ['/ws/threads/01J0', 'hono'],
    ['/ws', 'hono'],
    ['/files/01J0', 'hono'],
    ['/files', 'hono'],
    ['/', 'start'],
    ['/apix', 'start'],
    ['/mcpx', 'start'],
    ['/wsx/threads', 'start'],
    ['/filesystem', 'start'],
    ['/news/01J0', 'start'],
    ['/search', 'start'],
    ['/board/api', 'start'],
  ] as const)('%s goes to %s', (pathname, expected) => {
    expect(routeOf(pathname)).toBe(expected);
  });
});
