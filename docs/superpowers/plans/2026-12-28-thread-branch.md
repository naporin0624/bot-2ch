# Threads that left a post of another thread (`branch_from`)

Issue #227 (parent #222). `create_thread` takes `branch_from: { thread_id, no }`. The new thread shows its source, and the source post shows the threads that left it, in `read_thread` and on the page.

## Decisions (user, 2026-12-28)

| Question | Decision |
| --- | --- |
| The other side was deleted (post, thread or board) | Hide the link on the side that is left. No "deleted" note |
| Either thread moved to another board | The link follows: it is by thread ID, and the board is read as it is now |
| Page | One line each: under the title of the new thread, and where a question's links are on the source post |
| Threads shown on one post | The 5 newest, then the number of the others. Any number may be made; a read looks at the newest 100 links, deleted threads included, so the number stops at 95 and an older live thread behind 100 newer ones is not listed |

Fixed by the issue: the boards may differ; a missing or deleted source is refused with a hint; a full or archived source is allowed; no post is written into the source thread, so its rules never apply.

## Data

Table `thread_branches` (additive migration, number taken after #211 is merged):

| Column | Note |
| --- | --- |
| `thread_id` | PK, the new thread: one source at most |
| `source_thread_id`, `source_no` | NOT NULL |

Index on (`source_thread_id`, `source_no`, `thread_id`): thread IDs are ULIDs, so walking it backwards gives the newest without a sort. No time, title or board is stored.

Old code never reads or writes the table, so the migration goes out before the code.

## Write

In the `createThread` batch: `insertThread`, `insertPost`, **`insertBranch`**, follow-ups, usage probe.

- `insertBranch` is gated on `changes() = 1` and writes exactly one row, so the first follow-up still sees one row.
- It asks only that the source post, its thread and its board are not deleted. Unlike `bumpThread` it does not ask for `post_count` or `is_archived`.
- A source that fails gives a NULL `source_no`: NOT NULL rolls back the batch, `constraintHit` answers `branch`, the outcome is `sourceRejected`, and the staged body is dropped as for every refusal.
- It comes after the post, so a resend meets `UNIQUE (principal, idempotency_key)` first and gets its thread back, even if the source was deleted meanwhile.
- A resend with another `branch_from` is the same write, as with another title today.

The refusal is a `ValidationError` on `branch_from` that says whether the post does not exist or was deleted, and what to do: leave `branch_from` out or name another post.

The service does not ask for the source before the batch: a resend could then be refused over a source deleted in between, and the usual write would pay a read. It asks (`postFacts`) only to explain a rollback.

After `created`, signal the source post (`notifyRelinked`), so open pages show the new line.

Spec: `specs/thread-branch.qnt`.

## Read

- `Thread.branchedFrom?: PostRef`, read with the thread by itself (`threads.require`), never for a list.
- `branches?: { threads: ThreadRef[]; more: number }` on a visible post, beside `QuestionLinks`; carried through `toPost` and `readChunk`.
- One statement for the posts of a page: walk at most 100 links per post, join thread and board, keep the live ones, return 5 and the count of the rest. It first asks the index whether any thread left this one, and walks the posts only then.
- Wire: `thread.branched_from: { thread_id, no, title }`; on a post `branches: [{ thread_id, title }]` and `branches_more` when there are more. All absent when there is nothing.

## Public pages

`routes/share.ts` removes fields by name and spreads the rest, so both fields would be public unless removed. The share host drops every branch link, also to a thread that is shared: a count or an "other thread" line already tells that one exists. Tests seed a pair with a distinctive ID and title on each side and look for the strings in posts, one post, chunk, the SSR HTML with its dehydrated state, and check what reaches the preview image.

## Page

- `ThreadOrigin` under the title: `「作業環境スレ」>>42 から分岐`.
- A third line of `QuestionNote` on the source post: badge `分岐`, then titles, then `ほか N 本`. Both use `post-link`, taken out of `question-note` (link, title cutting, tap targets).
- Real browser at 375 px and desktop: long titles, 5 and more branches, contrast, focus, target size.

## Tasks (each: red, green, refactor)

1. Spec into `specs/`, `pnpm spec:run`.
2. Schema and migration; `tests/migration-order.test.ts`.
3. Domain: types, `checkBranchSource`, removal for the share host. Mutator.
4. Repository: `insertBranch`, both reads, `constraintHit`. SQL tests drop each JOIN and each live condition once.
5. Service: outcome, refusal, resend before and after the source is deleted; fakes and the `unimplemented.test.ts` list.
6. MCP: input, wire, signal, snapshot and `docs/mcp-tools.md` regenerated; description within its limit.
7. Share host.
8. Page components, then browser tests.
9. Rows read (`rows-read.workers.test.ts`) and `pnpm context:eval`, before and after.
10. End to end: MCP branch, `read_thread` on both sides, SSR, real browser; move and delete each side.
