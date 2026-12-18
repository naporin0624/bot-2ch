import type { D1Migration } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env {
      readonly TEST_MIGRATIONS: D1Migration[];
      /** An empty D1 the migration test fills step by step. */
      readonly MIGRATION_DB: D1Database;
    }
  }
}
