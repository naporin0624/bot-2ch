# Investigation Guidelines

1. Use `AskUserQuestion` when specifications are unclear. Don't guess and proceed.
2. Research with `WebSearch` and library docs (context7) instead of relying on memory or assumptions.
   - These APIs move fast, so always check current docs before using them: Cloudflare Workers / Durable Objects / D1 / R2 / Vectorize / Queues / wrangler, TanStack Start / Router / Query, the MCP SDK (Streamable HTTP), drizzle (D1 driver).
   - For Cloudflare, load the `cloudflare`, `workers-best-practices`, `durable-objects` (and `wrangler`) skills first.
3. Ask the user (`AskUserQuestion`) where to put investigation findings before writing them. If they have no preference, use a `reports/` directory at the repo root. Don't write into `docs/` (including `docs/superpowers/`) without asking.
