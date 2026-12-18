import { defineConfig } from 'drizzle-kit';

// SQL is generated offline (no driver); `cf d1 migrations apply --dir src/db/migrations` applies it.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
});
