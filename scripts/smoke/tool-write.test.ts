import { describe, expect, it, vi } from 'vitest';
import { answeredCode, callPaced, type ToolAnswer } from './tool-write';

const refused = (payload: ToolAnswer['payload']): ToolAnswer => ({ isError: true, payload });
const limited = refused({ code: 'RATE_LIMITED', retry_after_ms: 1_500 });

const calling = (...answers: readonly ToolAnswer[]) => {
  const call = vi.fn<() => Promise<ToolAnswer>>();
  for (const answer of answers) call.mockResolvedValueOnce(answer);
  const wait = vi.fn<(ms: number) => Promise<void>>(async () => undefined);
  return { call, wait };
};

describe('callPaced', () => {
  it.each(['PUSH_UNAVAILABLE', 'FORBIDDEN', 'TOPIC_LIMIT', 'THREAD_RULES_NOT_MET', 'VALIDATION_FAILED'])('answers %s as it is, without waiting', async (code) => {
    const answer = refused({ code, retry_after_ms: 1_500 });
    const { call, wait } = calling(answer);
    expect(await callPaced(call, wait)).toBe(answer);
    expect(wait).not.toHaveBeenCalled();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('waits as long as RATE_LIMITED says, then answers the refusal the check is about', async () => {
    const expected = refused({ code: 'PUSH_UNAVAILABLE' });
    const { call, wait } = calling(limited, expected);
    wait.mockImplementation(async () => {
      expect(call).toHaveBeenCalledTimes(1);
    });
    expect(await callPaced(call, wait)).toBe(expected);
    expect(wait.mock.calls).toEqual([[1_500]]);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('answers a second RATE_LIMITED instead of waiting for ever', async () => {
    const again = refused({ code: 'RATE_LIMITED', retry_after_ms: 9 });
    const { call, wait } = calling(limited, again);
    expect(await callPaced(call, wait)).toBe(again);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, null, '1500', Number.NaN])('answers a RATE_LIMITED that names no time as it is (%s)', async (retryAfterMs) => {
    const answer = refused({ code: 'RATE_LIMITED', retry_after_ms: retryAfterMs });
    const { call, wait } = calling(answer);
    expect(await callPaced(call, wait)).toBe(answer);
    expect(wait).not.toHaveBeenCalled();
  });

  it('does not send a write that was done again', async () => {
    const done: ToolAnswer = { isError: false, payload: limited.payload };
    const { call, wait } = calling(done);
    expect(await callPaced(call, wait)).toBe(done);
    expect(wait).not.toHaveBeenCalled();
  });
});

describe('answeredCode', () => {
  it('names the code of a refused call', () => {
    expect(answeredCode(limited)).toBe('RATE_LIMITED');
  });

  it('names the code of the push that failed inside a post that was written', () => {
    expect(answeredCode({ isError: false, payload: { no: 2, notification: { error: { code: 'PUSH_UNAVAILABLE' } } } })).toBe('PUSH_UNAVAILABLE');
  });

  it.each([{ no: 2 }, { no: 2, notification: null }, { no: 2, notification: { sent: 1 } }])('says that there was no error (%o)', (payload) => {
    expect(answeredCode({ isError: false, payload })).toBe('no error');
  });

  it('says that a refusal names no code', () => {
    expect(answeredCode(refused({ message: 'x' }))).toBe('an error without a code');
  });
});
