import { ForbiddenError } from '@bot-2ch/domain/errors';
import { Hono } from 'hono';
import { err, ok } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER } from '../csrf-header';
import { checkCSRF, requireSameOriginJSON } from './csrf';

const URL_ = 'https://bbs.example/api/boards/news';
const GOOD = { origin: 'https://bbs.example', [CSRF_HEADER]: '1', 'content-type': 'application/json' };

const request = (headers: Record<string, string>, url = URL_) => new Request(url, { method: 'DELETE', headers });

const without = (name: string): Record<string, string> => Object.fromEntries(Object.entries(GOOD).filter(([key]) => key !== name));

describe('checkCSRF', () => {
  it.each<{ name: string; headers: Record<string, string>; url?: string }>([
    { name: 'a same-origin JSON request with the header', headers: GOOD },
    { name: 'JSON with a charset', headers: { ...GOOD, 'content-type': 'application/json; charset=utf-8' } },
    { name: 'JSON with a space before its parameters', headers: { ...GOOD, 'content-type': 'application/json ; charset=utf-8' } },
    { name: 'JSON in another case', headers: { ...GOOD, 'content-type': 'Application/JSON' } },
    { name: 'a local dev origin with a port', headers: { ...GOOD, origin: 'http://localhost:5173' }, url: 'http://localhost:5173/api/boards/news' },
  ])('accepts $name', ({ headers, url }) => {
    const req = request(headers, url);
    expect(checkCSRF(req)).toEqual(ok(req));
  });

  it.each<{ name: string; headers: Record<string, string> }>([
    { name: 'no Origin', headers: without('origin') },
    { name: 'another origin', headers: { ...GOOD, origin: 'https://evil.example' } },
    { name: 'another scheme', headers: { ...GOOD, origin: 'http://bbs.example' } },
    { name: 'a null Origin', headers: { ...GOOD, origin: 'null' } },
    { name: 'no custom header', headers: without(CSRF_HEADER) },
    { name: 'a custom header with another value', headers: { ...GOOD, [CSRF_HEADER]: '0' } },
    { name: 'no content type', headers: without('content-type') },
    { name: 'a form', headers: { ...GOOD, 'content-type': 'application/x-www-form-urlencoded' } },
    { name: 'plain text', headers: { ...GOOD, 'content-type': 'text/plain' } },
    { name: 'a type that only ends like JSON', headers: { ...GOOD, 'content-type': 'text/x-application/json' } },
    { name: 'a JSON look-alike', headers: { ...GOOD, 'content-type': 'application/jsonp' } },
  ])('refuses $name', ({ headers }) => {
    expect(checkCSRF(request(headers))).toEqual(err(new ForbiddenError('cross-site request')));
  });
});

describe('requireSameOriginJSON', () => {
  const app = (handler: () => Response) => new Hono().delete('/api/boards/news', requireSameOriginJSON, handler);

  it('runs the handler for a same-origin JSON request', async () => {
    const handler = vi.fn<() => Response>(() => new Response('ok'));

    const res = await app(handler).request(request(GOOD));

    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('answers 403 FORBIDDEN without running the handler', async () => {
    const handler = vi.fn<() => Response>(() => new Response('ok'));

    const res = await app(handler).request(request(without(CSRF_HEADER)));

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'FORBIDDEN' });
    expect(handler).not.toHaveBeenCalled();
  });
});
