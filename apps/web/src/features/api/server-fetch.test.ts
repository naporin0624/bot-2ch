import { describe, expect, it, vi } from 'vitest';
import { MissingApiFetchError, apiFetchFromContext, createInProcessApiFetch } from './server-fetch';

const page = new Request('https://bbs.example/news/t1', { headers: { cookie: 'CF_Authorization=jwt', 'cf-access-jwt-assertion': 'jwt', 'cf-connecting-ip': '203.0.113.7', 'x-other': 'no' } });

describe('createInProcessApiFetch', () => {
  it('resolves the path against the page and forwards the Access auth headers only (the limits key on the principal they carry)', async () => {
    const dispatch = vi.fn<(request: Request) => Response>(() => new Response('ok'));
    const response = await createInProcessApiFetch(page, dispatch)('/api/boards?cursor=x', { headers: { accept: 'application/json' } });
    expect(await response.text()).toBe('ok');
    const sent = dispatch.mock.calls[0]?.[0];
    expect(sent?.url).toBe('https://bbs.example/api/boards?cursor=x');
    expect(sent?.headers.get('cookie')).toBe('CF_Authorization=jwt');
    expect(sent?.headers.get('cf-access-jwt-assertion')).toBe('jwt');
    expect(sent?.headers.get('cf-connecting-ip')).toBeNull();
    expect(sent?.headers.get('accept')).toBe('application/json');
    expect(sent?.headers.get('x-other')).toBeNull();
  });

  it('accepts a URL or a Request and keeps the method', async () => {
    const dispatch = vi.fn<(request: Request) => Response>(() => new Response(null));
    const fetch = createInProcessApiFetch(new Request('https://bbs.example/'), dispatch);
    await fetch(new URL('https://bbs.example/api/a'));
    await fetch(new Request('https://bbs.example/api/b'), { method: 'HEAD' });
    expect(dispatch.mock.calls.map(([request]) => [request.url, request.method, request.headers.get('cookie')])).toEqual([
      ['https://bbs.example/api/a', 'GET', null],
      ['https://bbs.example/api/b', 'HEAD', null],
    ]);
  });
});

describe('apiFetchFromContext', () => {
  it('returns the context apiFetch', () => {
    const apiFetch = async () => new Response(null);
    expect(apiFetchFromContext({ apiFetch })).toBe(apiFetch);
  });

  it.each([undefined, null, 'x', {}, { apiFetch: 'no' }])('throws without one (%o)', (context) => {
    expect(() => apiFetchFromContext(context)).toThrow(MissingApiFetchError);
  });

  it('says how to wire it', () => {
    expect(new MissingApiFetchError()).toMatchObject({ name: 'MissingApiFetchError', message: expect.stringContaining('handler.fetch(request, { context: { apiFetch } })') });
  });
});
