import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createObjectURLSigner, createPartSigner, r2Credentials } from './presign';

// The signature is checked against an independent SigV4 query-signing computation (AWS docs, "Authenticating
// Requests: Using Query Parameters"), not by signing again with aws4fetch.

const CREDS = { accountID: 'example-account', accessKeyID: 'test-access-key', secretAccessKey: 'test-secret-key', bucket: 'files-bucket' };
const DATETIME = '20261219T120000Z';
const HOST = 'example-account.r2.cloudflarestorage.com';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const hmac = (key: string | Buffer, text: string): Buffer => createHmac('sha256', key).update(text).digest();
const encode = (text: string): string => encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

const expectedGetSignature = (url: URL): string => {
  const query = [...url.searchParams.entries()]
    .filter(([name]) => name !== 'X-Amz-Signature')
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .toSorted()
    .join('&');
  const canonical = ['GET', url.pathname, query, `host:${HOST}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const scope = `${DATETIME.slice(0, 8)}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', DATETIME, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${CREDS.secretAccessKey}`, DATETIME.slice(0, 8)), 'auto'), 's3'), 'aws4_request');
  return createHmac('sha256', key).update(toSign).digest('hex');
};

const expectedSignature = (url: URL, contentLength: number): string => {
  const query = [...url.searchParams.entries()]
    .filter(([name]) => name !== 'X-Amz-Signature')
    .map(([name, value]) => `${encode(name)}=${encode(value)}`)
    .toSorted()
    .join('&');
  const canonical = ['PUT', url.pathname, query, `content-length:${contentLength}\nhost:${HOST}\n`, 'content-length;host', 'UNSIGNED-PAYLOAD'].join('\n');
  const scope = `${DATETIME.slice(0, 8)}/auto/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', DATETIME, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${CREDS.secretAccessKey}`, DATETIME.slice(0, 8)), 'auto'), 's3'), 'aws4_request');
  return createHmac('sha256', key).update(toSign).digest('hex');
};

describe('createPartSigner', () => {
  it('signs a PUT UploadPart URL for the key and upload id, bound to the part length, expiring with the session', async () => {
    const sign = createPartSigner(CREDS, () => new Date('2026-12-19T12:00:00Z'));
    const url = new URL(await sign({ key: 'files/01JFZ8Y3X5K7M9N0P1Q2R3S4U1', uploadID: 'upload/1+2', partNumber: 3, length: 8_388_608, expiresInSeconds: 900 }));

    expect([url.origin, url.pathname]).toEqual([`https://${HOST}`, '/files-bucket/files/01JFZ8Y3X5K7M9N0P1Q2R3S4U1']);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      partNumber: '3',
      uploadId: 'upload/1+2',
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `test-access-key/${DATETIME.slice(0, 8)}/auto/s3/aws4_request`,
      'X-Amz-Date': DATETIME,
      'X-Amz-Expires': '900',
      'X-Amz-SignedHeaders': 'content-length;host',
      'X-Amz-Signature': expectedSignature(url, 8_388_608),
    });
  });

  it('changes the signature with the part length (a bigger PUT does not match)', async () => {
    const sign = createPartSigner(CREDS, () => new Date('2026-12-19T12:00:00Z'));
    const input = { key: 'files/x', uploadID: 'u', partNumber: 1, length: 10, expiresInSeconds: 60 };
    const url = new URL(await sign(input));
    expect(url.searchParams.get('X-Amz-Signature')).toBe(expectedSignature(url, 10));
    expect(url.searchParams.get('X-Amz-Signature')).not.toBe(expectedSignature(url, 11));
  });
});

describe('createObjectURLSigner', () => {
  it('signs a GET URL for the key that expires after the given seconds', async () => {
    const sign = createObjectURLSigner(CREDS, () => new Date('2026-12-19T12:00:00Z'));
    const url = new URL(await sign({ key: 'files/01JFZ8Y3X5K7M9N0P1Q2R3S4U1', expiresInSeconds: 900 }));

    expect([url.origin, url.pathname]).toEqual([`https://${HOST}`, '/files-bucket/files/01JFZ8Y3X5K7M9N0P1Q2R3S4U1']);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `test-access-key/${DATETIME.slice(0, 8)}/auto/s3/aws4_request`,
      'X-Amz-Date': DATETIME,
      'X-Amz-Expires': '900',
      'X-Amz-SignedHeaders': 'host',
      'X-Amz-Signature': expectedGetSignature(url),
    });
  });
});

describe('r2Credentials (fail closed)', () => {
  it.each([
    { vars: { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', FILES_BUCKET_NAME: 'b' }, expected: { accountID: 'a', accessKeyID: 'k', secretAccessKey: 's', bucket: 'b' } },
    { vars: { R2_ACCOUNT_ID: ' a ', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', FILES_BUCKET_NAME: 'b' }, expected: { accountID: 'a', accessKeyID: 'k', secretAccessKey: 's', bucket: 'b' } },
    { vars: { R2_ACCOUNT_ID: '', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', FILES_BUCKET_NAME: 'b' }, expected: undefined },
    { vars: { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: ' ', R2_SECRET_ACCESS_KEY: 's', FILES_BUCKET_NAME: 'b' }, expected: undefined },
    { vars: { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: undefined, FILES_BUCKET_NAME: 'b' }, expected: undefined },
    { vars: { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', FILES_BUCKET_NAME: '' }, expected: undefined },
    { vars: { R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: '<your-r2-access-key-id>', R2_SECRET_ACCESS_KEY: 's', FILES_BUCKET_NAME: 'b' }, expected: undefined },
  ])('%#', ({ vars, expected }) => {
    expect(r2Credentials(vars)).toEqual(expected);
  });
});
