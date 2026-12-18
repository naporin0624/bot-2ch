// Test doubles for the Worker's env and ExecutionContext. Values are placeholders, never a real deployment.
export const TEST_TEAM_DOMAIN = 'https://example.cloudflareaccess.com';
export const TEST_AUD = 'test-aud';

const vars = {
  ENVIRONMENT: 'production',
  ADMIN_PRINCIPALS: '',
  MAX_BODY_BYTES: '1048576',
  MAX_IMAGE_BYTES: '10485760',
  MAX_ATTACHMENT_BYTES: '26214400',
  ATTACHMENT_DENYLIST: 'exe,dll',
  ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
  ACCESS_AUD: TEST_AUD,
  TRIP_PEPPER: 'test-pepper',
} satisfies Partial<Env>;

export const fakeEnv = (overrides: Partial<Env> = {}): Env => ({ ...vars, ...overrides }) as Env;

export type FakeExecutionContext = ExecutionContext & { readonly waited: () => readonly Promise<unknown>[] };

export const fakeExecutionContext = (): FakeExecutionContext => {
  let waited: readonly Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      waited = [...waited, promise];
    },
    passThroughOnException: () => undefined,
    props: {},
    waited: () => waited,
  };
  return ctx as FakeExecutionContext;
};
