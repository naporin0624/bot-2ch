import { defineConfig } from 'drizzle-kit';

// SQL is generated offline (no driver); wrangler applies it from the same folder (wrangler.jsonc migrations_dir).
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
});
