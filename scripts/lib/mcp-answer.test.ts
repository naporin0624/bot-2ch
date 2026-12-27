import { describe, expect, it } from 'vitest';
import { readMessage, textOf } from './mcp-answer';

describe('readMessage', () => {
  it('reads a JSON body and the last message of an event stream', () => {
    expect(readMessage('{"result":{"a":1}}')).toEqual({ result: { a: 1 } });
    expect(readMessage('event: message\ndata: {"result":{"a":1}}\n\nevent: message\ndata: {"result":{"a":2}}\n\n')).toEqual({ result: { a: 2 } });
  });

  it('refuses a body without a message', () => {
    expect(() => readMessage('x'.repeat(201))).toThrow(new Error(`no message in the answer: ${'x'.repeat(200)}`));
  });
});

it('puts the texts of an answer together', () => {
  expect(textOf({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] })).toBe('ab');
  expect(textOf({})).toBe('');
});
