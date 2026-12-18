import { AttachmentDeniedError, AttachmentTooLargeError } from '@bot-2ch/domain/errors';
import { err, ok as okResult } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { drive, FETCH_TIMEOUT_MS, fetchAttachment, judgeURL, readCapped, streamOf, toFetchResponse, watchSource } from './fetcher';
import type { FetchPorts } from './fetcher';

const PUBLIC = ['93.184.216.34'];
const resolve = vi.fn<FetchPorts['resolve']>(async () => PUBLIC);
const ports = (request: FetchPorts['request'], overrides: Partial<FetchPorts> = {}): FetchPorts => ({ resolve, request, timeoutMs: 1000, ...overrides });
const text = async (body: ReadableStream<Uint8Array>) => new Response(body).text();

describe('judgeURL', () => {
  it.each([
    ['https://example.com/x', PUBLIC, 'safe'],
    ['https://example.com/x', ['93.184.216.34', '10.0.0.1'], 'unsafe'],
    ['https://example.com/x', [], 'unresolved'],
    ['http://example.com/x', PUBLIC, 'unsafe'],
    ['https://1.1.1.1/x', [], 'safe'],
    ['https://10.0.0.1/x', PUBLIC, 'unsafe'],
    ['https://169.254.169.254/latest', PUBLIC, 'unsafe'],
  ])('%s resolving to %j → %s', async (raw, addresses, verdict) => {
    expect(await judgeURL(new URL(raw), async () => addresses)).toBe(verdict);
  });

  it('fails closed, as unresolved, when DNS fails', async () => {
    expect(
      await judgeURL(new URL('https://example.com/x'), async () => {
        throw new Error('NXDOMAIN');
      }),
    ).toBe('unresolved');
  });
});

describe('toFetchResponse', () => {
  it('reads a redirect with its location', async () => {
    expect(await toFetchResponse(new Response('moved', { status: 302, headers: { location: '/next' } }))).toEqual({ kind: 'redirect', location: '/next' });
  });

  it('reads a 2xx body with its declared length', async () => {
    const response = await toFetchResponse(new Response('abc', { headers: { 'content-length': '3' } }));
    expect(response.kind === 'ok' ? [response.length, await text(response.body)] : response).toEqual([3, 'abc']);
  });

  it('reads a multi-digit length', async () => {
    const response = await toFetchResponse(new Response('abcdefghij', { headers: { 'content-length': '10' } }));
    expect(response.kind === 'ok' ? response.length : response).toBe(10);
  });

  it.each(['', 'abc', '-1', '1.5'])('treats content-length %j as unknown', async (header) => {
    const response = await toFetchResponse(new Response('abc', { headers: header === '' ? {} : { 'content-length': header } }));
    expect(response.kind === 'ok' ? response.length : response).toBeUndefined();
  });

  it.each([
    ['404', new Response('x', { status: 404 }), 'error'],
    ['500', new Response('x', { status: 500 }), 'error'],
    ['3xx without a location', new Response('x', { status: 301 }), 'error'],
    ['300 without a location', new Response('x', { status: 300 }), 'error'],
    ['300 with a location', new Response(null, { status: 300, headers: { location: '/x' } }), 'redirect'],
    ['2xx without a body', new Response(null, { status: 204 }), 'error'],
    ['2xx with a location', new Response('x', { status: 299, headers: { location: '/x' } }), 'ok'],
  ] as const)('reads %s as %s', async (_name, response, kind) => {
    expect((await toFetchResponse(response)).kind).toBe(kind);
  });

  it.each(['gzip', 'br', 'deflate, gzip'])('ignores content-length under content-encoding %j (the runtime decodes the body)', async (encoding) => {
    const response = await toFetchResponse(new Response('abc', { headers: { 'content-length': '2', 'content-encoding': encoding } }));
    expect(response.kind === 'ok' ? response.length : response).toBeUndefined();
  });

  it('keeps content-length under content-encoding identity', async () => {
    const response = await toFetchResponse(new Response('abc', { headers: { 'content-length': '3', 'content-encoding': 'Identity' } }));
    expect(response.kind === 'ok' ? response.length : response).toBe(3);
  });

  it('treats a 400 with a location as an error', async () => {
    expect(await toFetchResponse(new Response('x', { status: 400, headers: { location: '/x' } }))).toEqual({ kind: 'error' });
  });
});

describe('drive', () => {
  it('follows a redirect after checking the new URL, with manual redirects and one deadline', async () => {
    const request = vi.fn<FetchPorts['request']>(async (url) =>
      url.pathname === '/a' ? new Response(null, { status: 302, headers: { location: '/b' } }) : new Response('ok', { headers: { 'content-length': '2' } }),
    );
    const resolveSpy = vi.fn<FetchPorts['resolve']>(async () => PUBLIC);

    const state = await drive(new URL('https://example.com/a'), ports(request, { resolve: resolveSpy }), 10);

    expect(state.kind).toBe('fetched');
    expect(request.mock.calls.map(([url]) => url.href)).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[1]).toBe(request.mock.calls[1]?.[1]);
    expect(request.mock.calls[0]?.[1]).toBeInstanceOf(AbortSignal);
  });

  it('never requests a name that does not resolve, and says so apart from unsafe', async () => {
    const request = vi.fn<FetchPorts['request']>(async () => new Response('x'));

    expect(await drive(new URL('https://nowhere.example/a'), ports(request, { resolve: async () => [] }), 10)).toEqual({ kind: 'failed', failure: { kind: 'unresolved' } });
    expect(request).not.toHaveBeenCalled();
  });

  it('never requests a redirect target that fails the guard', async () => {
    const request = vi.fn<FetchPorts['request']>(async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/admin' } }));

    expect(await drive(new URL('https://example.com/a'), ports(request), 10)).toEqual({ kind: 'failed', failure: { kind: 'unsafe' } });
    expect(request).toHaveBeenCalledOnce();
  });

  it('turns a rejected request into an error', async () => {
    const request = vi.fn<FetchPorts['request']>(async () => {
      throw new Error('timeout');
    });

    expect(await drive(new URL('https://example.com/a'), ports(request), 10)).toEqual({ kind: 'failed', failure: { kind: 'error' } });
  });

  it('times out after 10 seconds by default', () => {
    expect(FETCH_TIMEOUT_MS).toBe(10_000);
  });
});

describe('readCapped', () => {
  it('reads everything within the cap', async () => {
    expect(await readCapped(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]), 3)).toEqual({ chunks: [new Uint8Array([1, 2]), new Uint8Array([3])], bytes: 3 });
  });

  it('keeps reading at exactly the cap and stops past it', async () => {
    const result = await readCapped(streamOf([new Uint8Array(2), new Uint8Array(1), new Uint8Array(1), new Uint8Array(5)]), 3);
    expect(result.bytes).toBe(4);
  });

  it('stops at the first chunk past the cap and cancels the rest', async () => {
    const cancel = vi.fn<() => void>();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(2));
      },
      cancel,
    });

    expect((await readCapped(body, 3)).bytes).toBe(4);
    expect(cancel).toHaveBeenCalledOnce();
  });
});

describe('fetchAttachment', () => {
  const ok = (body: string, headers: Record<string, string> = {}) => vi.fn<FetchPorts['request']>(async () => new Response(body, { headers }));

  it('keeps the declared length', async () => {
    const result = await fetchAttachment(new URL('https://example.com/a'), ports(ok('abc', { 'content-length': '3' })), 10);

    expect(result.isOk() ? [result.value.length, await text(result.value.body)] : result).toEqual([3, 'abc']);
  });

  it('measures a body without a length', async () => {
    const result = await fetchAttachment(new URL('https://example.com/a'), ports(ok('abcd')), 10);

    expect(result.isOk() ? [result.value.length, await text(result.value.body)] : result).toEqual([4, 'abcd']);
  });

  it('accepts a body without a length of exactly the cap', async () => {
    expect((await fetchAttachment(new URL('https://example.com/a'), ports(ok('abc')), 3)).map((body) => body.length)).toEqual(okResult(3));
  });

  it('passes a body of declared length on without reading it', async () => {
    const unread = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('must not be read here'));
      },
    });
    const request = vi.fn<FetchPorts['request']>(async () => new Response(unread, { headers: { 'content-length': '3' } }));

    expect((await fetchAttachment(new URL('https://example.com/a'), ports(request), 10)).map((body) => body.length)).toEqual(okResult(3));
  });

  it('refuses a body without a length that passes the cap', async () => {
    expect(await fetchAttachment(new URL('https://example.com/a'), ports(ok('abcd')), 3)).toEqual(err(new AttachmentTooLargeError(4, 3)));
  });

  it('refuses a declared length over the cap before reading', async () => {
    expect(await fetchAttachment(new URL('https://example.com/a'), ports(ok('abcd', { 'content-length': '4' })), 3)).toEqual(err(new AttachmentTooLargeError(4, 3)));
  });

  it.each([
    ['an unsafe URL', 'https://10.0.0.1/a', ok('x'), new AttachmentDeniedError('unsafe-url')],
    ['an error status', 'https://example.com/a', vi.fn<FetchPorts['request']>(async () => new Response('x', { status: 500 })), new AttachmentDeniedError('fetch-failed')],
    ['a redirect loop', 'https://example.com/a', vi.fn<FetchPorts['request']>(async () => new Response(null, { status: 302, headers: { location: '/a' } })), new AttachmentDeniedError('fetch-failed')],
  ])('refuses %s', async (_name, raw, request, error) => {
    expect(await fetchAttachment(new URL(raw), ports(request), 10)).toEqual(err(error));
  });

  it('refuses a name that does not resolve as unsafe-url (the wire has no dns-failed reason yet)', async () => {
    expect(await fetchAttachment(new URL('https://nowhere.example/a'), ports(ok('x'), { resolve: async () => [] }), 10)).toEqual(err(new AttachmentDeniedError('unsafe-url')));
  });

  it('reports a body that fails while being measured', async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('reset'));
      },
    });
    const request = vi.fn<FetchPorts['request']>(async () => new Response(broken));

    expect(await fetchAttachment(new URL('https://example.com/a'), ports(request), 10)).toEqual(err(new AttachmentDeniedError('fetch-failed')));
  });
});

describe('watchSource', () => {
  it('passes the bytes through and reports no failure', async () => {
    const watched = watchSource(streamOf([new Uint8Array([1, 2]), new Uint8Array([3])]), 3);
    expect(new Uint8Array(await new Response(watched.body).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(watched.failed()).toBe(false);
  });

  it('ends short and remembers that the source broke mid-body (a timeout, a lost connection)', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
      pull(controller) {
        controller.error(new Error('connection lost'));
      },
    });
    const watched = watchSource(broken, 3);
    expect(new Uint8Array(await new Response(watched.body).arrayBuffer())).toEqual(new Uint8Array([1]));
    expect(watched.failed()).toBe(true);
  });

  it.each([
    ['shorter', [new Uint8Array([1, 2])], [1, 2]],
    ['longer', [new Uint8Array([1, 2]), new Uint8Array([3, 4])], [1, 2]],
  ])('ends a body %s than declared without its excess, and remembers it', async (_name, chunks, kept) => {
    const watched = watchSource(streamOf(chunks), 3);
    expect(new Uint8Array(await new Response(watched.body).arrayBuffer())).toEqual(new Uint8Array(kept));
    expect(watched.failed()).toBe(true);
  });

  it('cancels the source when the reader gives up', async () => {
    const cancel = vi.fn<(reason: unknown) => void>();
    const watched = watchSource(new ReadableStream<Uint8Array>({ cancel }), 3);
    await watched.body.cancel('enough');
    expect(cancel).toHaveBeenCalledWith('enough');
    expect(watched.failed()).toBe(false);
  });
});
