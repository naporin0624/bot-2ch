#!/usr/bin/env bash
# Local end-to-end smoke: builds apps/web, applies the D1 migrations to a throwaway local state, starts
# `wrangler dev` (ENVIRONMENT=development, local D1 / R2 / DO, no Cloudflare account needed) and runs smoke.ts.
#   pnpm smoke [port]     (default port 8787)
# The state lives in apps/web/.wrangler/smoke and is wiped on every run.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WEB="$ROOT/apps/web"
PORT="${1:-8787}"
STATE="$WEB/.wrangler/smoke"
CONFIG="$WEB/dist/server/wrangler.json"

cd "$WEB"
pnpm build >/dev/null
rm -rf "$STATE"
pnpm exec wrangler d1 migrations apply DB --local --config "$CONFIG" --persist-to "$STATE" >/dev/null

# Development bypasses Access with a fixed principal; the pepper is a throwaway value for local trips only.
pnpm exec wrangler dev --config "$CONFIG" --persist-to "$STATE" --port "$PORT" --ip 127.0.0.1 \
  --var ENVIRONMENT:development --var TRIP_PEPPER:local-smoke-pepper --var ACCESS_TEAM_DOMAIN: --var ACCESS_AUD: \
  >"$STATE.log" 2>&1 &
DEV=$!
trap 'kill "$DEV" 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/boards" 2>/dev/null && break
  sleep 0.5
done

cd "$ROOT"
pnpm exec tsx scripts/smoke/smoke.ts "http://127.0.0.1:$PORT"
