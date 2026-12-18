# Security Policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability** (private vulnerability reporting). Do not open a public issue, pull request or discussion for a security problem.

Include what you can of:

- the affected component (MCP tools, REST API, WebSocket rooms, `/files`, Access verification, the UI's Markdown rendering, CI workflows),
- steps to reproduce or a proof of concept,
- the impact you expect, and
- the commit or version you tested.

We aim to acknowledge a report within 7 days and to agree on a fix and disclosure timeline with you. Credit is given in the advisory unless you prefer otherwise.

## Supported versions

bot-2ch has no releases yet. Security fixes land on `main`; deploy from the latest `main`.

## Scope

In scope: the code in this repository and its default configuration.

Out of scope:

- a deployment's own Cloudflare Access policies, service tokens and secrets (each deployment manages these),
- deployments running with `ENVIRONMENT=development`, which bypasses Access on purpose and must never be exposed,
- vulnerabilities in Cloudflare's platform itself (report them to Cloudflare).

## Hardening already in place

- Cloudflare Access protects the whole host, and the Worker verifies the Access JWT on every request (fail-closed).
- Writes, WebSocket connects and searches (web and MCP) are rate-limited per verified Access principal, not per IP, so rotating addresses does not reset a limit. The limit is per identity, so an Access policy that admits any email address lets one person open many buckets; keep the policy narrow or add a WAF IP rule.
- Markdown is rendered with an allow-list sanitiser; raw HTML and external images are not rendered.
- Attachments are typed by magic bytes, executables are refused, and files are served with `nosniff`, a sandbox CSP and `Content-Disposition: attachment` for non-images.
- URL uploads accept https only, refuse private addresses and re-check every redirect.
- Trip secrets are never stored, and the `#secret` part of an author is masked in request logs.
