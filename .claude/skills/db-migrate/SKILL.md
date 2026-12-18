---
name: db-migrate
description: Generate a Drizzle migration for D1 from schema changes, review it, and optionally apply it locally
disable-model-invocation: true
allowed-tools: Bash(pnpm *:*), Bash(wrangler d1 migrations *:*), Bash(ls:*), Read, Glob, Grep
argument-hint: "--generate-only"
---

# DB Migrate

Generate and verify Drizzle migrations for D1 after schema changes.

Paths (design spec §3.3): schema in `apps/web/src/db/` (drizzle schema), migrations in `apps/web/src/db/migrations/`.

Before the first run, check `apps/web/drizzle.config.ts` (it does not exist until `apps/web` is scaffolded): `dialect: 'sqlite'`, `schema` and `out` pointing at the paths above, and no driver (or `driver: 'd1-http'` only for remote introspection). Check that the wrangler config's `d1_databases[].migrations_dir` points at the same `out` directory. Use the real script names from `apps/web/package.json` if they exist; otherwise call drizzle-kit directly with `pnpm -C apps/web exec drizzle-kit …`.

## Step 1: Detect Schema Changes

Compare current schema files against the latest migration snapshot:

```bash
ls -la apps/web/src/db/migrations/meta/
ls apps/web/src/db/
```

## Step 2: Generate Migration

Run Drizzle Kit to generate migration SQL from the schema diff:

```bash
pnpm -C apps/web exec drizzle-kit generate   # or the package's db:generate script
```

If no changes are detected, report "No schema changes found" and stop.

## Step 3: Review Generated SQL

Read the newly generated migration file and verify:

1. Table names match schema definitions
2. Column types are correct
3. Foreign keys and indexes are present (e.g. `threads(board_slug, last_posted_at DESC, id)`)
4. No destructive operations (DROP TABLE/COLUMN) unless intended
5. **SQLite limits:** no `ALTER` that SQLite cannot do in place (changing a column's type, adding a constraint or FK to an existing column, dropping a PK / UNIQUE column). drizzle-kit turns those into a table rebuild (`__new_<table>` + copy + drop + rename): hand-edit it and wrap it with `PRAGMA defer_foreign_keys = on` (design spec §4).
6. **Keys intact:** `posts` keeps `PRIMARY KEY (thread_id, no)` and `UNIQUE (principal, idempotency_key)`; `post_attachments` keeps `PRIMARY KEY (thread_id, no, idx)`. Numbering correctness depends on them.
7. **FTS5:** drizzle-kit does not generate FTS5 virtual tables or their triggers. They live in hand-written custom SQL migrations (`drizzle-kit generate --custom`); check that a schema change to `posts` did not leave those triggers out of date.

Display the generated SQL to the user for review.

## Step 4: Verify Consistency

```bash
pnpm typecheck
```

Ensure the migration is consistent with TypeScript types.

## Step 5: Summary

Report:

- Migration file path and name
- Tables/columns affected
- Any destructive operations or table rebuilds (highlight with warning)

$ARGUMENTS

If `--generate-only` is specified: Stop here, do not apply.

Otherwise, apply to the **local** D1 only:

```bash
pnpm -C apps/web exec wrangler d1 migrations apply <DB binding or database name> --local
```

- `--remote` (production D1) runs **only when the user explicitly asks for it**. Never apply remotely on your own.
- Tests under `@cloudflare/vitest-pool-workers` start from an empty D1: the test setup must apply the migrations (`readD1Migrations(migrationsDir)` in the vitest config, `applyD1Migrations(env.DB, env.TEST_MIGRATIONS)` in the setup file). A new migration is picked up there automatically; re-run those tests.
