// What GET /api/web-push/key tells the smoke about the target: no VAPID secrets (503) or a usable public key (200).

export type PushKeyVerdict = { readonly kind: 'unavailable' } | { readonly kind: 'configured' } | { readonly kind: 'invalid'; readonly reason: string };

const UNCOMPRESSED_P256_POINT_BYTES = 65;

const isUncompressedP256Point = (publicKey: string): boolean => {
  if (!/^[A-Za-z0-9_-]+$/.test(publicKey)) return false;
  const bytes = Buffer.from(publicKey, 'base64url');
  return bytes.length === UNCOMPRESSED_P256_POINT_BYTES && bytes[0] === 0x04;
};

const publicKeyOf = (body: unknown): unknown => (typeof body === 'object' && body !== null ? (body as { publicKey?: unknown }).publicKey : undefined);

export const judgePushKey = (status: number, body: unknown): PushKeyVerdict => {
  if (status === 503) {
    const error = typeof body === 'object' && body !== null ? (body as { error?: unknown }).error : undefined;
    return error === 'PUSH_UNAVAILABLE' ? { kind: 'unavailable' } : { kind: 'invalid', reason: '503 without PUSH_UNAVAILABLE' };
  }
  if (status !== 200) return { kind: 'invalid', reason: `status ${status}` };
  const publicKey = publicKeyOf(body);
  if (typeof publicKey !== 'string' || !isUncompressedP256Point(publicKey)) return { kind: 'invalid', reason: 'publicKey is not an unpadded base64url uncompressed P-256 point' };
  return { kind: 'configured' };
};
