import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Workers-runtime tests (D1 batches, the Room DO) in workerd. Not part of `pnpm test`: run with
//   cd apps/web && pnpm exec vitest run --config vitest.workers.config.ts
// The entry is a test Worker exporting RoomDO, so TanStack Start's virtual modules stay out.
export default defineConfig(async () => {
  const migrations = await readD1Migrations('./src/db/migrations');
  return {
    plugins: [
      cloudflareTest({
        main: './test/workers/entry.ts',
        miniflare: {
          compatibilityDate: '2026-12-01',
          compatibilityFlags: ['nodejs_compat'],
          d1Databases: ['DB', 'MIGRATION_DB'],
          r2Buckets: ['FILES', 'BODIES'],
          durableObjects: { ROOM: { className: 'RoomDO', useSQLite: true } },
          bindings: { TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: {
      name: 'web-workers',
      include: ['test/workers/**/*.workers.test.ts'],
    },
  };
});
