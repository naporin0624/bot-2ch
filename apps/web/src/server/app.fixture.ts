import { UnauthorizedError } from '@bot-2ch/domain/errors';
import { errAsync } from 'neverthrow';
import { createApp, type AppDeps } from './app';
import { fakeEnv, fakeExecutionContext } from './env.fixture';
import { fakeServices, type ServiceOverrides } from './services/fake.fixture';

export const quietDeps: AppDeps = {
  verifyAccessToken: () => errAsync(new UnauthorizedError()),
  print: () => undefined,
  renderPage: () => new Response('page'),
};

/** The app as a signed-in developer sees it (ENVIRONMENT=development bypasses Access). */
export const requestApp = async (path: string, overrides: ServiceOverrides = {}, init: RequestInit = {}): Promise<Response> =>
  createApp(() => fakeServices(overrides), quietDeps).request(path, init, fakeEnv({ ENVIRONMENT: 'development' }), fakeExecutionContext());
