import { describe, expect, it } from 'vitest';
import { generateVAPIDKeys } from './vapid-keys';
import { judgePushKey } from './smoke-push';

describe('judgePushKey', () => {
  it('reads 503 PUSH_UNAVAILABLE as a server without VAPID secrets', () => {
    expect(judgePushKey(503, { error: 'PUSH_UNAVAILABLE' })).toEqual({ kind: 'unavailable' });
  });

  it('refuses a 503 that is not PUSH_UNAVAILABLE', () => {
    expect(judgePushKey(503, { error: 'OTHER' }).kind).toBe('invalid');
    expect(judgePushKey(503, null).kind).toBe('invalid');
  });

  it('reads 200 with a real VAPID public key as configured', async () => {
    const { publicKey } = await generateVAPIDKeys();
    expect(judgePushKey(200, { publicKey })).toEqual({ kind: 'configured' });
  });

  it.each([[{}], [null], [{ publicKey: '' }], [{ publicKey: 42 }], [{ publicKey: 'not base64url!' }], [{ publicKey: 'AAAA' }], [{ publicKey: `${'A'.repeat(86)}=` }]])(
    'refuses a 200 whose body is %o',
    (body) => {
      expect(judgePushKey(200, body).kind).toBe('invalid');
    },
  );

  it('says why it refused', async () => {
    const { publicKey } = await generateVAPIDKeys();
    expect(judgePushKey(503, { error: 'OTHER' })).toEqual({ kind: 'invalid', reason: '503 without PUSH_UNAVAILABLE' });
    expect(judgePushKey(404, { publicKey })).toEqual({ kind: 'invalid', reason: 'status 404' });
    expect(judgePushKey(200, {})).toEqual({ kind: 'invalid', reason: 'publicKey is not an unpadded base64url uncompressed P-256 point' });
  });

  it('refuses bodies that are not objects without throwing', () => {
    expect(judgePushKey(200, undefined).kind).toBe('invalid');
    expect(judgePushKey(503, undefined).kind).toBe('invalid');
    expect(judgePushKey(200, 'text').kind).toBe('invalid');
    expect(judgePushKey(503, 'PUSH_UNAVAILABLE').kind).toBe('invalid');
  });

  it('refuses stray characters around, or standard-base64 characters in, a valid key', async () => {
    const { publicKey } = await generateVAPIDKeys();
    expect(judgePushKey(200, { publicKey: `!${publicKey}` }).kind).toBe('invalid');
    expect(judgePushKey(200, { publicKey: `${publicKey}!` }).kind).toBe('invalid');
    expect(judgePushKey(200, { publicKey: `${publicKey}\n` }).kind).toBe('invalid');
    const standard = Buffer.from([0x04, ...Array.from({ length: 64 }, () => 0xfb)])
      .toString('base64')
      .replace(/=+$/, '');
    expect(standard).toMatch(/[+/]/);
    expect(judgePushKey(200, { publicKey: standard }).kind).toBe('invalid');
  });

  it('refuses a key of the wrong length that starts with 0x04', () => {
    const short = Buffer.from([0x04, ...Array.from({ length: 31 }, () => 1)]).toString('base64url');
    expect(judgePushKey(200, { publicKey: short }).kind).toBe('invalid');
  });

  it('refuses a 65-byte key that is not an uncompressed point', () => {
    const compressedLead = Buffer.from([0x02, ...Array.from({ length: 64 }, () => 1)]).toString('base64url');
    expect(judgePushKey(200, { publicKey: compressedLead }).kind).toBe('invalid');
  });

  it('refuses a non-200 status even with a valid key body', async () => {
    const { publicKey } = await generateVAPIDKeys();
    expect(judgePushKey(201, { publicKey }).kind).toBe('invalid');
  });

  it.each([201, 401, 404, 500, 502])('refuses status %i without a usable body', (status) => {
    expect(judgePushKey(status, { publicKey: 'x' }).kind).toBe('invalid');
  });
});
