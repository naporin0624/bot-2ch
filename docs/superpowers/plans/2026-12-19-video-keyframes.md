# fetch_attachment: a few keyframes of a video (issue #6)

`fetch_attachment` (#5) answers a video with a presigned download link only. Most chat-style MCP clients cannot
download and decode a video, so they still cannot see what is in it. Hand them a few frames as MCP `image` content
next to the link.

## Decisions (the user, 2026-12-19)

- Media Transformations through the Worker binding (`MEDIA: bindings.media()`): it reads the private R2 object as a
  stream, so no public source URL and nothing outside Access. The binding is in open beta (not billed); later it
  shares the Image Transformations allowance (5,000 unique transformations a month free).
- Frames are made lazily on the first `fetch_attachment` of a video, stored in R2 under `files/<id>/frames/` and
  reused. They go away with the attachment (moderation delete, sweep).
- Without the `MEDIA` binding the answer stays what it is today (link only).

## Shape of the frames

The server does not know a video's duration (only width / height are measured from the head), so evenly spaced
`frame` extractions cannot be timed. One `spritesheet` output with `imageCount: 4` lets Media pick 4 evenly spaced
frames over the first `min(duration, 60s)`, in one transformation and one object: `files/<id>/frames/0.jpg`
(`n = 0`: room for more sheets later). The sheet is scaled to at most 1280 px wide; a sheet over the inline image cap
is not used.

## Lifecycle (specs/video-frames.qnt)

- `generate`: only for an attachment that is `attached` when read; it may finish after a delete started.
- purge (`deleteObject` fx of attachment-lifecycle): deletes `files/<id>` and `files/<id>/frames/0.jpg`, then saves
  `objectDeleted`. A failure leaves the mark `requested`; the Cron reruns both deletes.
- File sweep over `files/`: a frame key is owned only while its parent row exists and its object is not deleted
  (`object_deleted_at IS NULL`). A sheet written after the purge (the race above) is then unowned and swept after the
  grace, like any orphan. Owning frames by "row exists" alone would keep them forever (rows are never deleted).

## Behaviour

| Video, attached | MEDIA | Answer |
| --- | --- | --- |
| sheet in R2 | bound | link + `preview: { kind: 'frames', count: 4 }` + image content (the stored sheet) |
| no sheet yet | bound | make the sheet from the R2 object, store it, then as above |
| making / storing / reading the sheet fails | bound | link only (logged); a store failure still returns the sheet |
| sheet over the inline cap | bound | link only |
| any | not bound | link only (today's answer) |
| any | any, signer missing | `UPLOADS_UNAVAILABLE` (unchanged) |

## Tasks (TDD, each Red first)

1. `services/attachment/frame-key.ts` (pure): `frameKey(r2Key)`, `parentOf(key)` (a frame key → its attachment key,
   any other key → itself) and `ownedKeys(keys, rows)` (a key is owned when its parent row is there; a frame key also
   needs `objectDeletedAt === null`). Tests for each case.
2. `repositories/files.ts`: `FileStore.find(key)` → the body or `undefined` when R2 has no object (unlike `get`,
   which fails). `createFileListing.owned` queries parents and applies `ownedKeys`. Workers test with real R2 / D1:
   a frame of a live attachment is owned, of an object-deleted one is not, of an unknown id is not.
3. `repositories/media.ts`: `createFrameMaker(media)` = `media.input(video).transform({ width: 1280, fit:
   'scale-down' }).output({ mode: 'spritesheet', imageCount: 4 }).media()` wrapped as `ResultAsync` (fake binding
   test checks the options).
4. `services/attachment/delivery.ts`: `DeliveryDeps.frames: FrameMaker | undefined`, `files: find / get / put`;
   the `link` variant gains `preview: { kind: 'none' } | { kind: 'frames'; count; data }`. Tests: the table above,
   that a stored sheet is reused without calling MEDIA, that a new sheet is stored under `frameKey`, that every
   failure degrades to `none`.
5. `services/moderation/purge.ts`: `deleteObject` deletes the frame key too, before `objectDeleted` is saved; a failed
   frame delete leaves the mark requested. Tests.
6. MCP: `toDeliveryResult` adds the image content and `preview` in the text; description mentions frames. Snapshot.
7. Wiring: `MEDIA: bindings.media()` in `cloudflare.config.ts`; `write-services.ts` passes `createFrameMaker(env.MEDIA)`
   (undefined when unbound). README / design spec tool tables.
8. `pnpm lint && pnpm typecheck && pnpm test`, Workers tests, quint, mutator 100% on the diff.

## Review round 1 (PR #8)

- Media's `input` / `transform` / `output` can throw synchronously: the whole chain is built inside
  `ResultAsync.fromThrowable` (test: each stage throwing).
- Negative cache: a Media failure or a sheet over the cap saves `files/<id>/frames/none`; a fetch that sees it answers
  no frames without asking Media again. Only `video/mp4` is sent (Media takes H.264 MP4 up to 10 minutes).
- The sheet lifecycle is a DU automaton in `packages/domain/src/frame-sheet.ts` (`absent` / `making` /
  `stored{save}` / `failed{save}`, `transition` / `fx`), mirrored by `specs/video-frames.qnt` (`atMostOneMake`,
  `bugNoNegativeCache`). The key helpers moved there too (no repository → services import).
- No time bound on the fetch: a fetch never waits for Media. With nothing stored it answers `preview: pending` and the
  make runs in `ctx.waitUntil` (`Promise.race` is banned by oxlint, and a deadline would leave the make running anyway).
- Logs name the stage (`Media failed`, `R2 read failed`, `R2 save failed`, `sheet over the cap` with the size); a video
  already gone (a purge raced the fetch) is not logged.
- The purge deletes the object, the sheet and the marker.

## Security review (PR #8): in-flight dedup

- Racing first fetches each started a make. Now a fetch with no sheet and no marker claims
  `files/<id>/frames/making` with an R2 conditional put (`onlyIf: { etagDoesNotMatch: '*' }`); only the winner
  defers the make, the others answer `pending`. A claim older than `FRAME_CLAIM_TTL_MS` (60 s, above the 30 s a
  make gets in ctx.waitUntil) is taken over with a put conditional on its etag.
- The automaton gained `making{holder: self | other}` and `abandoned`; `fx` emits `release` (delete the claim) after a
  save, a failure marker or an abandoned make. The purge and the sweep cover `frames/making` like the other keys.
- quint: `bugNoClaim` violates `atMostOneMake` (racing fetches each make one); `neverClaimLost` is the witness.
- Tests: two concurrent first fetches → one Media call (node fake and real R2), claim semantics on R2 (one winner,
  stale takeover, released), release on success / failure / abandon, a failed claim or release is logged.

## Last round (PR #8 re-review)

- The failure marker carries a reason in R2 custom metadata: `oversize` blocks for good, `media` (possibly transient:
  5xx, rate or beta limits) and `died` block for `FRAME_FAILURE_RETRY_MS` (24 h) and then the video is tried again
  (`markerBlocks`, reading the upload time with `head`).
- The claim carries `attempt` in its custom metadata; each takeover of a dead make's claim (the 30 s waitUntil limit)
  counts one more and warns "previous make died". Past `FRAME_MAX_ATTEMPTS` (3) the fetch saves a `died` marker,
  releases the claim and answers without a preview, so a bot is not told `pending` forever.
- A make that stops before Media keeps the claim for its TTL: releasing it would reset the attempt count (quint found
  die, die, abandon, … looping Media calls without a bound).
- quint: `die` (inflight − 1, claim kept), `expire` (takeover), `giveUp`, `markerExpire`; `oneMakeAtATime` and
  `boundedAttempts` (Media calls between marker expiries ≤ 3) with `bugNoAttemptCap`; witnesses `neverTakenOver`,
  `neverGaveUp`. Hard witnesses were checked 5 times each (all found).
- The tool description says `pending` means "call again later".
