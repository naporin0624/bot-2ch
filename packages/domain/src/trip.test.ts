import { createHmac } from 'node:crypto';
import { err, ok } from 'neverthrow';
import { describe, expect, it, vi } from 'vitest';
import { ValidationError } from './errors';
import type { Trip } from './model';
import { MAX_AUTHOR_NAME_CHARS, TRIP_CHARS, displayAuthor, encodeBase64URL, formatTrip, parseAuthor, redactAuthor, resolveAuthor } from './trip';

const nameRequired = new ValidationError([{ path: 'author', message: 'name is required' }]);
const nameTooLong = new ValidationError([{ path: 'author', message: `name is longer than ${MAX_AUTHOR_NAME_CHARS} characters` }]);

describe('parseAuthor (design spec §8.3)', () => {
  it.each<{ name: string; raw: string; expected: ReturnType<typeof parseAuthor> }>([
    { name: 'a plain name', raw: '名無しさん', expected: ok({ kind: 'plain', name: '名無しさん' }) },
    { name: 'name#secret', raw: '名無し#secret', expected: ok({ kind: 'tripped', name: '名無し', secret: 'secret' }) },
    { name: 'only the first # splits', raw: 'a#b#c', expected: ok({ kind: 'tripped', name: 'a', secret: 'b#c' }) },
    { name: 'an empty secret is no trip', raw: 'bot#', expected: ok({ kind: 'plain', name: 'bot' }) },
    { name: '◆ in the name becomes ◇', raw: '偽◆ABCDEFGHIJ', expected: ok({ kind: 'plain', name: '偽◇ABCDEFGHIJ' }) },
    { name: 'every ◆ is replaced', raw: '◆a◆', expected: ok({ kind: 'plain', name: '◇a◇' }) },
    { name: 'look-alikes of ◆ become ◇', raw: 'a♦b◈c⬥d◊e❖f', expected: ok({ kind: 'plain', name: 'a◇b◇c◇d◇e◇f' }) },
    { name: 'a look-alike trip is defused', raw: '名無し♦AbCdEfGhIj', expected: ok({ kind: 'plain', name: '名無し◇AbCdEfGhIj' }) },
    { name: 'control characters are removed', raw: 'a\u0000b\nc\u007fd\u0085e', expected: ok({ kind: 'plain', name: 'abcde' }) },
    { name: 'zero-width and bidi controls are removed', raw: 'a\u200bb\u200fc\u202ad\u202ee\u2066f\u2069g', expected: ok({ kind: 'plain', name: 'abcdefg' }) },
    { name: 'a name of only invisible characters is required', raw: '\u200b\u202e', expected: err(new ValidationError([{ path: 'author', message: 'name is required' }])) },
    { name: 'the name is trimmed', raw: '  bot  #s', expected: ok({ kind: 'tripped', name: 'bot', secret: 's' }) },
    { name: 'the name is NFC', raw: 'が', expected: ok({ kind: 'plain', name: 'が' }) },
    { name: 'the secret is NFC', raw: 'x#が', expected: ok({ kind: 'tripped', name: 'x', secret: 'が' }) },
    { name: 'the secret keeps its spaces', raw: 'x# s ', expected: ok({ kind: 'tripped', name: 'x', secret: ' s ' }) },
    { name: 'an empty name is rejected', raw: '#secret', expected: err(nameRequired) },
    { name: 'a blank name is rejected', raw: '   ', expected: err(nameRequired) },
    { name: 'an empty author is rejected', raw: '', expected: err(nameRequired) },
    { name: 'a name of the maximum length', raw: 'あ'.repeat(MAX_AUTHOR_NAME_CHARS), expected: ok({ kind: 'plain', name: 'あ'.repeat(MAX_AUTHOR_NAME_CHARS) }) },
    { name: 'a name over the maximum length', raw: 'あ'.repeat(MAX_AUTHOR_NAME_CHARS + 1), expected: err(nameTooLong) },
    { name: 'length counts code points', raw: '𩸽'.repeat(MAX_AUTHOR_NAME_CHARS), expected: ok({ kind: 'plain', name: '𩸽'.repeat(MAX_AUTHOR_NAME_CHARS) }) },
  ])('$name', ({ raw, expected }) => {
    expect(parseAuthor(raw)).toEqual(expected);
  });

  it('allows 64 characters', () => {
    expect(MAX_AUTHOR_NAME_CHARS).toBe(64);
  });
});

describe('encodeBase64URL', () => {
  // RFC 4648 §10 test vectors, in the URL-safe alphabet without padding.
  it.each<{ input: string; expected: string }>([
    { input: '', expected: '' },
    { input: 'f', expected: 'Zg' },
    { input: 'fo', expected: 'Zm8' },
    { input: 'foo', expected: 'Zm9v' },
    { input: 'foob', expected: 'Zm9vYg' },
    { input: 'fooba', expected: 'Zm9vYmE' },
    { input: 'foobar', expected: 'Zm9vYmFy' },
  ])('$input → $expected', ({ input, expected }) => {
    expect(encodeBase64URL(new TextEncoder().encode(input))).toBe(expected);
  });

  it('uses - and _ instead of + and /', () => {
    expect(encodeBase64URL(Uint8Array.from([0xfb, 0xff, 0xbf]))).toBe('-_-_');
  });

  it('matches Node for every byte value', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    expect(encodeBase64URL(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
  });
});

describe('formatTrip', () => {
  it('is the first 10 characters of base64url(digest)', () => {
    const digest = Uint8Array.from({ length: 32 }, (_, index) => index * 7);
    expect(formatTrip(digest)).toBe(Buffer.from(digest).toString('base64url').slice(0, 10));
    expect(TRIP_CHARS).toBe(10);
  });
});

describe('resolveAuthor', () => {
  const pepper = 'test-pepper';
  const hmac = vi.fn<(message: string) => Promise<Uint8Array>>(async (message) => Uint8Array.from(createHmac('sha256', pepper).update(message, 'utf8').digest()));

  it('signs the NFC secret and keeps 10 characters', async () => {
    const expected = createHmac('sha256', pepper).update('が', 'utf8').digest('base64url').slice(0, 10);
    expect(await resolveAuthor('名無し#が', hmac)).toEqual(ok({ name: '名無し', trip: expected as Trip }));
    expect(hmac).toHaveBeenLastCalledWith('が');
  });

  it('has no trip without a secret, and does not call hmac', async () => {
    hmac.mockClear();
    expect(await resolveAuthor('bot', hmac)).toEqual(ok({ name: 'bot', trip: null }));
    expect(hmac).not.toHaveBeenCalled();
  });

  it('rejects an empty name without calling hmac', async () => {
    hmac.mockClear();
    expect(await resolveAuthor('#s', hmac)).toEqual(err(nameRequired));
    expect(hmac).not.toHaveBeenCalled();
  });
});

describe('displayAuthor', () => {
  it.each<{ name: string; trip: string | null; expected: string }>([
    { name: 'bot', trip: null, expected: 'bot' },
    { name: 'bot', trip: 'AbCdEfGhIj', expected: 'bot◆AbCdEfGhIj' },
  ])('$name / $trip → $expected', ({ name, trip, expected }) => {
    expect(displayAuthor({ name, trip: trip as Trip | null })).toBe(expected);
  });
});

describe('redactAuthor (for request logs)', () => {
  it.each<{ raw: string; expected: string }>([
    { raw: 'bot', expected: 'bot' },
    { raw: 'bot#secret', expected: 'bot#***' },
    { raw: 'bot#', expected: 'bot#***' },
    { raw: '#a#b', expected: '#***' },
  ])('$raw → $expected', ({ raw, expected }) => {
    expect(redactAuthor(raw)).toBe(expected);
  });
});
