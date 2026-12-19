import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['**/node_modules/**', '**/dist/**', '**/*.d.ts', '**/*.config.*', '**/styled-system/**'],
    },
    projects: [
      // Each workspace package opts in by shipping its own vitest.config.ts (set `test.name`).
      'packages/*/vitest.config.ts',
      'apps/*/vitest.config.ts',
      {
        test: {
          name: 'root',
          environment: 'node',
          setupFiles: ['plugins/vitest.setup.ts'],
          include: ['tests/**/*.{test,spec}.ts', 'scripts/**/*.{test,spec}.ts', 'plugins/**/*.{test,spec}.ts'],
        },
      },
    ],
  },
});
