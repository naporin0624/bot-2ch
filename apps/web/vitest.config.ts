import { defineConfig } from 'vitest/config';

// Node tests (services, routes, MCP tools with fake services) and UI component tests (`*.test.tsx`, which opt into
// jsdom with a `@vitest-environment jsdom` docblock). Workers-runtime tests (D1, RoomDO) have their own config.
export default defineConfig({
  test: {
    name: 'web',
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', 'src/**/*.browser.test.{ts,tsx}'],
    globalSetup: ['./scripts/ensure-styled-system.ts'],
    passWithNoTests: true,
  },
});
