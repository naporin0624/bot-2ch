---
name: diagnosing-missing-edge-compression
description: Use when a response served through Cloudflare (the bot-2ch Worker, its SSR HTML, Hono JSON or Workers Static Assets) arrives uncompressed — no content-encoding header, transferred size equals raw size despite Accept-Encoding gzip/br/zstd — or when auditing transfer sizes shows full-size HTML/JS.
---

# Diagnosing Missing Edge Compression on Cloudflare

## Overview

**Cloudflare's edge refuses to transform (= compress) any response carrying a strong ETag.** A strong ETag (`"abc"`, no `W/` prefix) promises byte-identity; compressing would break that promise, so the edge skips compression entirely. This is the #1 cause of uncompressed responses behind Cloudflare and it applies to Worker-generated responses AND Workers Static Assets.

Facts that counter the usual wrong guesses:

- Cloudflare **does** auto-compress Worker-generated responses (gzip/br/zstd, per Accept-Encoding). No CompressionStream, no in-worker compression needed.
- Workers Static Assets are **not** "uncompressed by design" — their default strong ETag is what blocks compression.
- An explicit `Content-Encoding: identity` from the Worker also blocks it.
- Zone toggles (Brotli setting) are almost never the cause.

## Verify (before theorizing)

```bash
# Same size with and without Accept-Encoding == not compressed. Trust bytes, not headers.
curl -s -o /dev/null -w '%{size_download}\n' https://bot-2ch.napochaan.dev/
curl -s -H 'Accept-Encoding: gzip, br' -o /dev/null -w '%{size_download}\n' https://bot-2ch.napochaan.dev/
```

Then correlate: list several routes' `etag` / `content-encoding` headers (`/`, a thread page, `/api/...`, a hashed asset). If every route WITH a strong ETag is uncompressed and every route WITHOUT one is compressed, that correlation is the proof.

## Fixes for bot-2ch

| Path | Fix | Why this shape |
|---|---|---|
| Worker-rendered: TanStack Start SSR HTML, Hono JSON (`/api/*`) | In a Hono middleware, after `await next()`, rewrite a strong ETag to weak `W/"..."` with `c.header('ETag', …)` | Weak ETag keeps If-None-Match 304s while permitting transforms |
| Hashed build assets served by Workers Static Assets (the TanStack Start / Vite client output, e.g. `/assets/*`) | `_headers` in the assets directory: `! ETag` + `Cache-Control: public, max-age=31536000, immutable` | Static Assets are served BEFORE the Worker runs — no middleware can reach them. Hashed URLs need no validator; removing ETag without adding `immutable` would regress to full re-downloads |
| Images from R2 via `/images/*` | Leave the ETag alone | Images are incompressible anyway, and stable URLs need ETag 304s |
| `/mcp` (Streamable HTTP) and `/ws/*` | Do not apply these assumptions | SSE / streamed responses and WebSocket upgrades are not buffered bodies; do not judge them by `size_download`, and do not add ETags or compression middleware to them |

## Common Mistakes

- Adding in-worker CompressionStream — unnecessary; fix the ETag instead.
- Removing an asset ETag without upgrading Cache-Control to `immutable` — kills 304 revalidation.
- Judging a deploy "broken" from headers fetched < 1 min after deploy — Worker version propagation lags; re-check after a minute.
- Judging from `wrangler dev` / localhost — the edge does the compression, local dev does not.
- Reasoning from headers alone — always compare transferred byte counts.
