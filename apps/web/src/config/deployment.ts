// Deployment-specific values for cloudflare.config.ts. They come from the process environment (a shell
// export or a CI secret), never from tracked files; unset or empty values fall back to the generic names.
type DeploymentEnv = Readonly<Record<string, string | undefined>>;

type D1Target = { readonly name: string; readonly id: string };

/** Rate-limit namespace ids: numbers chosen per account, so they must not clash with another Worker's. */
type RateLimitNamespaces = { readonly write: string; readonly websocket: string; readonly search: string };

export type Deployment = {
  readonly d1: D1Target;
  readonly filesBucket: string;
  readonly bodiesBucket: string;
  readonly domains: readonly string[];
  readonly adminPrincipals: string;
  readonly rateLimitNamespaces: RateLimitNamespaces;
  /** The account of the R2 S3 endpoint presigned uploads go to; empty turns the presigned path off. */
  readonly r2AccountID: string;
};

export type Environment = 'development' | 'production';

const D1_NAME = 'bot-2ch';

/** Placeholder id that keys the local D1 (dev, smoke). A deploy sets BOT2CH_D1_ID to the real database id. */
export const LOCAL_D1_ID = '00000000-0000-4000-8000-000000000000';

const valueOf = (env: DeploymentEnv, key: string): string | undefined => {
  const value = env[key];
  return value === '' ? undefined : value;
};

const toDomains = (raw: string): readonly string[] =>
  raw
    .split(',')
    .map((domain) => domain.trim())
    .filter((domain) => domain !== '');

/** BOT2CH_R2_ACCOUNT_ID, else the account the deploy itself targets. */
const r2AccountOf = (env: DeploymentEnv): string => valueOf(env, 'BOT2CH_R2_ACCOUNT_ID') ?? valueOf(env, 'CLOUDFLARE_ACCOUNT_ID') ?? '';

export const readDeployment = (env: DeploymentEnv): Deployment => ({
  d1: { name: D1_NAME, id: valueOf(env, 'BOT2CH_D1_ID') ?? LOCAL_D1_ID },
  filesBucket: valueOf(env, 'BOT2CH_FILES_BUCKET') ?? 'bot-2ch-files',
  bodiesBucket: valueOf(env, 'BOT2CH_BODIES_BUCKET') ?? 'bot-2ch-bodies',
  domains: toDomains(env['BOT2CH_DOMAINS'] ?? ''),
  adminPrincipals: env['BOT2CH_ADMIN_PRINCIPALS'] ?? '',
  rateLimitNamespaces: {
    write: valueOf(env, 'BOT2CH_RATE_LIMITER_NAMESPACE') ?? '1001',
    websocket: valueOf(env, 'BOT2CH_WS_RATE_LIMITER_NAMESPACE') ?? '1002',
    search: valueOf(env, 'BOT2CH_SEARCH_RATE_LIMITER_NAMESPACE') ?? '1003',
  },
  r2AccountID: r2AccountOf(env),
});

// Only an explicit development mode (Vite's default for `vite dev`) bypasses Access; every other mode fails closed.
export const environmentForMode = (mode: string | undefined): Environment => (mode === 'development' ? 'development' : 'production');
