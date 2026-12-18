# Phase 3b: rate limits keyed by the Access principal

Branch: `phase-3b-ratelimit`. Every limit (write / WebSocket connects / search, and the Room DO's per-client socket cap) keys on the principal accessAuth verified, not on CF-Connecting-IP.

Why: Cloudflare's Rate Limiting docs advise against IP keys; the whole host is behind fail-closed Access, so every request past accessAuth carries a principal. IPv6 rotation inside a /64 and a missing CF-Connecting-IP stop being bypasses.

## Model

- `packages/domain/src/rate-limit-key.ts`: a pure decision (no state, like `access-decision.ts`)
  - `RateLimitScope = 'write' | 'ws' | 'search'`
  - `RateLimitSubject = verified(principal) | development | unverified`; `rateLimitSubject(principal | undefined, environment)` picks it. `development` comes from `environment`, first
  - `rateLimitKey(scope, principal, environment)`: `write:<principal>` (unchanged from before), `<scope>:dev` (one shared bucket per scope), `<scope>:unverified` (cannot happen past accessAuth; a shared bucket, never unlimited)
- Room DO socket cap: the tag is the `ws` key, bounded to the 256-character hibernation tag limit. The service sets it on the request it forwards to the DO in an internal header, overwriting whatever the client sent; a request without it falls into the shared `unverified` tag

## quint first

`specs/admission.qnt`: clients (principal, address) open and close sockets in one room; the cap is per key.
- `admissionCorrect` (key = principal): invariant `perPrincipalCapped` holds
- `admissionBugIP` (key = address): one principal rotating addresses breaks `perPrincipalCapped`
- `admissionBugClientTag` (the DO trusts a tag header the client sent): a client naming a fresh tag per socket breaks `perPrincipalCapped`
- witness `neverRefused` is violated (the cap is reachable)

## TDD steps (Red confirmed before Green each time)

1. domain `rate-limit-key.test.ts`: table subject × scope → key; `rateLimitSubject` table principal × environment
2. `write-guard.test.ts`: keys via `rateLimitKey('write', …)`; production string unchanged, development `write:dev`
3. `admission.test.ts`: `admit({ room, fromClient })`, `MAX_CLIENT_CONNECTIONS`, `roomTag(key)` bounds at 256
4. `search-limit.test.ts`: production + verified principal → `search:<principal>`; development → `search:dev`; no IP needed; limiter errors still fail open
5. app-level: a production page request carrying only the Access JWT, sent through `createInProcessApiFetch` into `createApp`, spends `search:<principal>` like a direct call
6. `server-fetch.test.ts`: forwards cookie + `cf-access-jwt-assertion`, no longer `cf-connecting-ip`
7. `realtime/index.test.ts`: `connect(ref, request, principal)` spends `ws:<principal>`; the forwarded request carries the tag header and a client-sent one is replaced
8. `room.workers.test.ts`: cap per tag header; another principal still gets in; no header → shared tag
9. remove `client-ip.ts` and its accepted mutants; README, design spec §2.3 / §6
10. `pnpm exec mutator --since main` → zero unaccepted survivors; `pnpm lint && pnpm typecheck && pnpm test && pnpm test:workers`
