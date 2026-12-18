import { defineConfig } from 'vitest/config';

// Node tests (services, routes, MCP tools with fake services). Workers-runtime tests (D1, RoomDO)
// get their own config with @cloudflare/vitest-plugin in the Phase 1 spike (workers-sdk#16850).
export default defineConfig({
  test: {
    name: 'web',
    environment: 'node',
    include: ['src/**/*.test.ts'],
    passWithNoTests: true,
  },
});
