import { defineConfig } from 'vitest/config';

// Mutation testing covers packages/domain, apps/web services, jobs, features, the realtime client and the deployment config (design spec §10). One flat
// project (no `projects`) so mutator's instrumentation reaches the code; the ui jsdom tests stay out.
export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 60_000,
    include: [
      'packages/domain/src/**/*.test.ts',
      'apps/web/src/server/**/*.test.ts',
      'apps/web/src/features/**/*.test.ts',
      'apps/web/src/realtime/**/*.test.ts',
      'apps/web/src/config/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
  },
});
