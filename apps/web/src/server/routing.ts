// Paths the Hono app owns (design spec §3.1); everything else is a TanStack Start page.
const HONO_PREFIXES = ['/api', '/mcp', '/ws', '/files'] as const;

export type Destination = 'hono' | 'start';

export const routeOf = (pathname: string): Destination => (HONO_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)) ? 'hono' : 'start');
