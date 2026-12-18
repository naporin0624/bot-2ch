import { UnauthorizedError } from '@bot-2ch/domain/errors';
import type { Principal } from '@bot-2ch/domain/model';
import type { MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { errAsync, okAsync, ResultAsync } from 'neverthrow';
import type { HonoEnv } from '../services/types';
import { decideAccess, principalFromClaims } from './access-decision';

export type VerifyTarget = { readonly issuer: string; readonly audience: string; readonly certsURL: string };

/** Verifies a `cf-access-jwt-assertion` and returns its claims. */
export type VerifyAccessToken = (token: string, target: VerifyTarget) => ResultAsync<JWTPayload, UnauthorizedError>;

export type GetKeySet = (certsURL: string) => JWTVerifyGetKey;

/** One remote key set per certs URL, so the JWKS is fetched once per isolate, not per request. */
export const cachedRemoteKeySets = (): GetKeySet => {
  let keySets: ReadonlyMap<string, JWTVerifyGetKey> = new Map();
  return (certsURL) => {
    const cached = keySets.get(certsURL);
    if (cached !== undefined) return cached;
    const created = createRemoteJWKSet(new URL(certsURL));
    keySets = new Map([...keySets, [certsURL, created]]);
    return created;
  };
};

export const createJoseVerifier =
  (getKeySet: GetKeySet): VerifyAccessToken =>
  (token, target) =>
    ResultAsync.fromPromise(jwtVerify(token, getKeySet(target.certsURL), { issuer: target.issuer, audience: target.audience, algorithms: ['RS256'] }), (cause) => new UnauthorizedError({ cause })).map(
      (verified) => verified.payload,
    );

/** A secret that was never put is absent from env (undefined) despite its `string` type; '' sends it down the misconfigured path. */
const secretOrEmpty = (value: string | undefined): string => value ?? '';

const resolvePrincipal = (verify: VerifyAccessToken, env: Env, token: string | undefined): ResultAsync<Principal, UnauthorizedError> => {
  const decision = decideAccess({ environment: env.ENVIRONMENT, teamDomain: secretOrEmpty(env.ACCESS_TEAM_DOMAIN), aud: secretOrEmpty(env.ACCESS_AUD) }, token);
  switch (decision.kind) {
    case 'bypass':
      return okAsync(decision.principal);
    case 'verify':
      return verify(decision.token, decision).andThen(principalFromClaims);
    case 'deny':
      if (decision.reason === 'misconfigured') console.error('[accessAuth] ACCESS_TEAM_DOMAIN / ACCESS_AUD are not set; denying every request');
      return errAsync(new UnauthorizedError());
    default: {
      const _exhaustive: never = decision;
      return _exhaustive;
    }
  }
};

/** Fail-closed Cloudflare Access check in front of every route (design spec §3.2). */
export const accessAuth =
  (verify: VerifyAccessToken): MiddlewareHandler<HonoEnv> =>
  async (c, next) =>
    resolvePrincipal(verify, c.env, c.req.header('cf-access-jwt-assertion')).match(
      async (principal) => {
        c.set('principal', principal);
        await next();
        return undefined;
      },
      (error) => c.json({ error: error.code }, error.statusCode),
    );
