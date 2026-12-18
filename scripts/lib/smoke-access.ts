// The smoke's Cloudflare Access credentials: a service token read from the environment (never argv), sent on every
// request when the smoke targets a deployed Worker. Without one the smoke talks to the local development build.

export type SmokeAccessEnv = {
  readonly BOT2CH_SMOKE_CLIENT_ID?: string | undefined;
  readonly BOT2CH_SMOKE_CLIENT_SECRET?: string | undefined;
};

export type SmokeAccess =
  | { readonly kind: 'headers'; readonly headers: Readonly<Record<string, string>> }
  | { readonly kind: 'incomplete'; readonly missing: 'BOT2CH_SMOKE_CLIENT_ID' | 'BOT2CH_SMOKE_CLIENT_SECRET' };

const present = (value: string | undefined): value is string => value !== undefined && value !== '';

export const smokeAccessHeaders = (env: SmokeAccessEnv): SmokeAccess => {
  const id = env.BOT2CH_SMOKE_CLIENT_ID;
  const secret = env.BOT2CH_SMOKE_CLIENT_SECRET;
  if (!present(id) && !present(secret)) return { kind: 'headers', headers: {} };
  if (!present(id)) return { kind: 'incomplete', missing: 'BOT2CH_SMOKE_CLIENT_ID' };
  if (!present(secret)) return { kind: 'incomplete', missing: 'BOT2CH_SMOKE_CLIENT_SECRET' };
  return { kind: 'headers', headers: { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret } };
};
