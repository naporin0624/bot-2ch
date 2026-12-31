import { describe, expect, it, vi } from 'vitest';
import { jsonOf, refusalOf, sendPaced } from './rest-write';

const limited = (headers: Record<string, string>): Response => Response.json({ error: 'RATE_LIMITED' }, { status: 429, headers });

const sending = (...answers: readonly Response[]) => {
  const send = vi.fn<() => Promise<Response>>();
  for (const answer of answers) send.mockResolvedValueOnce(answer);
  const wait = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
  return { send, wait };
};

describe('sendPaced', () => {
  it.each([200, 400, 403, 503])('answers a %i as it is, without waiting', async (status) => {
    const answer = new Response('{}', { status, headers: { 'Retry-After': '1' } });
    const { send, wait } = sending(answer);
    expect(await sendPaced(send, wait)).toBe(answer);
    expect(wait).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits the seconds a 429 names before it sends the write again', async () => {
    const done = Response.json({ share: {} });
    const { send, wait } = sending(limited({ 'Retry-After': '60' }), done);
    wait.mockImplementation(async () => {
      expect(send).toHaveBeenCalledTimes(1);
    });
    expect(await sendPaced(send, wait)).toBe(done);
    expect(wait.mock.calls).toEqual([[60_000]]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('answers a second 429 instead of waiting for ever', async () => {
    const again = limited({ 'Retry-After': '60' });
    const { send, wait } = sending(limited({ 'Retry-After': '60' }), again);
    expect(await sendPaced(send, wait)).toBe(again);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it.each([[{}], [{ 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }], [{ 'Retry-After': '' }]])('answers a 429 that names no seconds as it is (%o)', async (headers) => {
    const answer = limited(headers);
    const { send, wait } = sending(answer);
    expect(await sendPaced(send, wait)).toBe(answer);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('refusalOf', () => {
  it('names the status and the error code, and leaves the body to the caller', async () => {
    const answer = limited({});
    expect(await refusalOf(answer)).toBe('429 RATE_LIMITED');
    expect(await answer.json()).toEqual({ error: 'RATE_LIMITED' });
  });

  it.each(['<html>Bad gateway</html>', '{"message":"no code"}', 'null', ''])('names the status alone when the body has no code (%s)', async (body) => {
    expect(await refusalOf(new Response(body, { status: 502 }))).toBe('502');
  });
});

describe('jsonOf', () => {
  it('reads a JSON body', async () => {
    expect(await jsonOf(Response.json({ share: { url: 'u' } }))).toEqual({ share: { url: 'u' } });
  });

  it.each(['<html>Sign in</html>', ''])('answers undefined for a body that is not JSON (%s)', async (body) => {
    expect(await jsonOf(new Response(body))).toBeUndefined();
  });
});
