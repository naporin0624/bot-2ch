import { afterEach, describe, expect, it, vi } from 'vitest';

import { readLastFlush } from './last-flush.ts';
import { createFakeBoard, createMemoryFiles, type FakeBoard, type MemoryFiles } from './mod-host.fixture.ts';
import { createModMemory, type ModMemoryHost } from './mod-memory.ts';
import { MOD_FLUSH_BUDGET_MS } from './mod-flush.ts';
import { PROJECT_CACHE_MS } from './project-cache.ts';
import { RECALL_BLOCK_NAME } from './recall-context.ts';
import { loginNotice, unapprovedNotice } from './recall.ts';
import { SHORT_SECRET_NOTICE } from './session-start.ts';

const ROOT = '/work/repo';
const DATA = '/data';
const HOME = '/home/u';
const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OPTIONS = { url: 'https://bbs.example.com' };
const CORE = [{ name: 'currentDate', text: 'today' }];

type Setup = {
  readonly marker?: boolean;
  /** Whether the person approved the project; the marker alone records nothing. */
  readonly approved?: boolean;
  readonly options?: Readonly<Record<string, unknown>>;
  /** What $.model.complete does before it answers; the summary it answers is always 要約. */
  readonly onSummary?: (timeoutMs: number) => void;
  readonly failWrites?: boolean;
  /** A write to a path that holds this text is refused (EACCES). */
  readonly failWritesOf?: string;
  /** A write to a path this answers true for is refused (EACCES), asked at each write. */
  readonly refuseWrite?: (path: string) => boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly hookEnv?: Readonly<Record<string, string>>;
  /** How long the board takes to answer, in real milliseconds. */
  readonly boardDelayMS?: number;
  /** What $.fs.stat answers as realPath with { resolve: true }. */
  readonly realPaths?: Readonly<Record<string, string>>;
  /** Run at each $.session.root(), before it answers. */
  readonly onRoot?: () => void;
  /** Run at each board call, before it answers. */
  readonly onFetch?: () => void;
  /** The first posts the board refuses with a 503. */
  readonly failPosts?: number;
  /** What each git run waits for before it answers. */
  readonly gitHeld?: Promise<void>;
};

// Each host fs call takes a tick, as the host's do, so a write the hook does not await is not on disk when it resolves.
const later = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));

type Run = { readonly argv: string; readonly cwd: string | undefined; readonly timeoutMs: number | undefined };

const setUp = (setup: Setup = {}) => {
  // The data dir is there and empty, as the host makes it: spool/ and every file in it come from the mod.
  const approvals = JSON.stringify({ v: 1, projects: setup.approved === false ? [] : [{ root: ROOT, key: 'github.com/owner/repo' }] });
  const files: MemoryFiles = createMemoryFiles({ [`${DATA}/approvals.json`]: approvals, ...(setup.marker === false ? { [`${ROOT}/README.md`]: '' } : { [`${ROOT}/.bot2ch-memory`]: '' }) }, [DATA]);
  const board: FakeBoard = createFakeBoard();
  const timers: (() => void)[] = [];
  const waited: Promise<unknown>[] = [];
  const runs: Run[] = [];
  const writes: string[] = [];
  const summaries: number[] = [];
  const session = { id: 'sess-1' };
  const refused = { posts: setup.failPosts ?? 0 };
  const env: Readonly<Record<string, string>> = { HOME, ...setup.env };
  const host: ModMemoryHost = {
    fs: {
      read: async (path) => {
        await later();
        return files.read(path);
      },
      write: async (path: string, text: string, options?: { readonly ifVersion: number }) => {
        await later();
        writes.push(options === undefined ? path : `${path} ifVersion ${options.ifVersion}`);
        if (setup.failWrites === true || (setup.failWritesOf !== undefined && path.includes(setup.failWritesOf)) || setup.refuseWrite?.(path) === true)
          throw new Error('HooksError: write failed: EACCES');
        return files.write(path, text, options?.ifVersion);
      },
      rename: async (from, to) => {
        await later();
        files.rename(from, to);
      },
      remove: async (path) => {
        await later();
        files.remove(path);
      },
      list: async (path) => files.list(path),
      stat: async (path: string, options?: { readonly resolve: true }) => {
        const realPath = setup.realPaths?.[path];
        return options?.resolve === true && realPath !== undefined ? { size: 0, mtimeMs: 1, realPath } : files.stat(path);
      },
    },
    http: {
      fetch: async (_url, init) => {
        await new Promise((resolve) => setTimeout(resolve, setup.boardDelayMS ?? 0));
        setup.onFetch?.();
        const isPost = (init.body ?? '').includes('"name":"post"');
        if (isPost && refused.posts > 0) {
          refused.posts = refused.posts - 1;
          return { status: 503, ok: false, headers: {}, text: '' };
        }
        return board.respond(init.body ?? '');
      },
    },
    process: {
      run: async (argv, init) => {
        runs.push({ argv: argv.join(' '), cwd: init?.cwd, timeoutMs: init?.timeoutMs });
        // chmod 700 fails on a directory that is not there, as it does on disk.
        if (argv[0] === 'chmod') return { exitCode: files.isDir(argv[2] ?? '') ? 0 : 1, stdout: '', stderr: '' };
        await setup.gitHeld;
        // ls-files --error-unmatch: exit 1 is an untracked marker; any other git read is not answered.
        return { exitCode: argv.includes('ls-files') ? 1 : 128, stdout: '', stderr: '' };
      },
      hookEnv: async () => setup.hookEnv ?? { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PLUGIN_ROOT: '/plugin' },
    },
    env: { get: async (name) => env[name] },
    session: {
      root: async () => {
        setup.onRoot?.();
        return ROOT;
      },
      id: async () => session.id,
      waitUntil: (work) => {
        waited.push(work);
      },
    },
    vcs: {
      detect: async ({ path }) => (path === ROOT ? { vcs: 'git', root: ROOT, mainRoot: null, revision: SHA, branch: 'trunk', remote: 'https://github.com/owner/repo.git' } : null),
    },
    clock: {
      after: (_ms, fn) => {
        timers.push(fn);
      },
    },
    model: {
      complete: async (request) => {
        summaries.push(request.timeoutMs);
        setup.onSummary?.(request.timeoutMs);
        return { isAnswered: true, text: '要約' };
      },
    },
  };
  const memory = createModMemory(host, setup.options ?? OPTIONS);
  // Runs what the hooks left on the clock, then waits for everything they handed $.session.waitUntil.
  const settle = async (): Promise<void> => {
    timers.splice(0).forEach((fn) => fn());
    await Promise.all(waited.splice(0));
  };
  const spool = (): readonly string[] => files.paths().filter((path) => path.startsWith(`${DATA}/spool/`));
  const spoolText = (): string =>
    spool()
      .map((path) => files.text(path) ?? '')
      .join('');
  const lastFlush = () => readLastFlush(files.text(`${DATA}/last-flush.json`) ?? '');
  const posts = (): readonly string[] => board.calls.filter((call) => call.name === 'post').map((call) => String(call.args['body']));
  return { memory, files, board, runs, writes, summaries, waited, settle, spool, spoolText, lastFlush, posts, session };
};

// Git that answers only once released, so a test can ask again while a gate waits for it.
const heldGit = (): { readonly held: Promise<void>; readonly release: () => void } => {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release: () => release() };
};

const untilGitRuns = async (runs: readonly Run[]): Promise<void> => {
  for (let wait = 0; wait < 100 && !runs.some((run) => run.argv.includes('ls-files')); wait = wait + 1) await later();
};

const editCall = { tool: 'Edit', file_path: `${ROOT}/src/wired.ts`, old_string: 'a', new_string: 'b' };
const turn = { answer: 'wired it', usage: { model: 'claude-test-1' } };

afterEach(() => {
  vi.useRealTimers();
});

describe('createModMemory, one turn', () => {
  it('spools the prompt, the edit and the answer, and posts them once after the turn', async () => {
    const { memory, board, settle, spool, lastFlush } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.toolCall(editCall);
    await memory.turnComplete(turn);
    expect(board.calls).toEqual([]);
    await settle();
    const posts = board.calls.filter((call) => call.name === 'post');
    expect(posts).toHaveLength(1);
    const body = String(posts[0]?.args['body']);
    expect([body.includes('wire the mod'), body.includes('`wired.ts`'), body.includes('wired it'), body.split('\n').at(-1)]).toEqual([
      true,
      true,
      true,
      `<sub>session sess-1 · claude-code · claude-test-1 · trunk@${SHA}</sub>`,
    ]);
    expect(spool()).toEqual([]);
    expect(lastFlush()).toMatchObject({ writer: 'mod', outcome: 'posted', key: 'github.com/owner/repo', posted: 1 });
  });

  // #55: the claim renames a spool only while it holds `<spool>.lock`, which a Node flush child takes with 'wx'.
  it('takes `<spool>.lock` with a write at version 0 for the claim, and removes it once the batch is taken', async () => {
    const { memory, files, writes, settle, posts } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    const [source] = files.paths().filter((path) => path.startsWith(`${DATA}/spool/`));
    await settle();
    expect(writes.filter((write) => write.endsWith('.lock ifVersion 0'))).toEqual([`${source}.lock ifVersion 0`]);
    expect([posts().length, files.paths().filter((path) => path.endsWith('.lock'))]).toEqual([1, []]);
  });

  it('takes nothing from a spool whose lock another flush holds, and keeps it for a later turn', async () => {
    const { memory, files, settle, posts, spool } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    const held = spool();
    held.forEach((path) => files.write(`${path}.lock`, ''));
    await settle();
    expect([posts(), spool()]).toEqual([[], [...held, ...held.map((path) => `${path}.lock`)].sort()]);
  });

  // The real check on a Mac: chmod 700 of a spool/ not yet there failed, every append was refused, and nothing was posted.
  it('records the first turn into a fresh data dir that has no spool/ yet, with chmod only of the data dir', async () => {
    const { memory, files, runs, settle, lastFlush } = setUp();
    expect(files.isDir(`${DATA}/spool`)).toBe(false);
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    expect([lastFlush()?.outcome, runs.filter((run) => run.argv.startsWith('chmod')).map((run) => run.argv)]).toEqual(['posted', [`chmod 700 ${DATA}`]]);
  });

  it('says in last-flush.json that a turn was not spooled, not that there was nothing to post', async () => {
    const { memory, settle, lastFlush } = setUp({ failWritesOf: '/spool/' });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.toolCall(editCall);
    await memory.turnComplete(turn);
    await settle();
    expect(lastFlush()).toMatchObject({ outcome: 'failed', reason: 'spool: io EACCES; a turn was not spooled', key: 'github.com/owner/repo', posted: 0 });
  });

  it('names a refused append once: the flush after it records only its own outcome', async () => {
    const refusing = { on: true };
    const { memory, settle, lastFlush } = setUp({ refuseWrite: (path) => refusing.on && path.includes('/spool/') });
    await memory.promptSubmit({ text: 'lost' });
    await memory.turnComplete(turn);
    await settle();
    const first = lastFlush()?.outcome;
    refusing.on = false;
    await memory.promptSubmit({ text: 'kept' });
    await memory.turnComplete(turn);
    await settle();
    expect([first, lastFlush()?.outcome]).toEqual(['failed', 'posted']);
  });

  it('hands the flush to $.session.waitUntil and starts it only after the hook', async () => {
    const { memory, board, waited } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    expect([waited.length, board.calls.length]).toEqual([1, 0]);
  });

  it('flushes nothing for a subagent turn: its calls are in the main turn', async () => {
    const { memory, waited, spool } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete({ ...turn, agentId: 'agent-1' });
    expect([waited.length, spool().length]).toEqual([0, 1]);
  });

  it('records nothing, and starts no flush, in a project that has not opted in', async () => {
    const { memory, files, board, waited } = setUp({ marker: false });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.toolCall(editCall);
    await memory.turnComplete(turn);
    expect([files.paths().filter((path) => path.startsWith(DATA)), waited.length, board.calls]).toEqual([[`${DATA}/approvals.json`], 0, []]);
  });

  it('keeps the spool when the marker is gone by the flush: the gate is decided again before posting', async () => {
    const { memory, files, board, settle, spool, lastFlush } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    files.remove(`${ROOT}/.bot2ch-memory`);
    await settle();
    expect([board.calls, spool().length, lastFlush()?.outcome]).toEqual([[], 1, 'not-recorded']);
  });

  it('fails open: a host that refuses every write still lets each hook go on', async () => {
    const { memory } = setUp({ failWrites: true });
    await expect(memory.promptSubmit({ text: 'wire the mod' })).resolves.toBeUndefined();
    await expect(memory.toolCall(editCall)).resolves.toBeUndefined();
    await expect(memory.turnComplete(turn)).resolves.toBeUndefined();
  });
});

describe('createModMemory, the flush deadline', () => {
  const summarizing = (onSummary: (timeoutMs: number) => void) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    return setUp({ options: { ...OPTIONS, summarizer: 'claude' }, onSummary });
  };

  it('gives the summary 20 s and still posts in the reserve it leaves, all inside the budget', async () => {
    const { memory, board, settle, summaries } = summarizing((timeoutMs) => vi.setSystemTime(Date.now() + timeoutMs));
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    expect([summaries, board.calls.filter((call) => call.name === 'post').length]).toEqual([[20_000], 1]);
    expect(Date.now() - 1_000_000).toBeLessThanOrEqual(MOD_FLUSH_BUDGET_MS);
  });

  it('calls nothing past the deadline: a summary that overran leaves the batch for the next turn', async () => {
    const { memory, board, settle, spool, lastFlush } = summarizing(() => vi.setSystemTime(Date.now() + MOD_FLUSH_BUDGET_MS));
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    expect([board.calls, spool().filter((path) => path.includes('pending-')).length, lastFlush()?.outcome, lastFlush()?.reason]).toEqual([
      [],
      1,
      'failed',
      'network; the batch waits for the next Stop',
    ]);
  });
});

describe('createModMemory, the recall', () => {
  it('adds the recall block after the core blocks, and saves the mentions cursor only after answering', async () => {
    const { memory, files, settle } = setUp();
    // A post gives the identity its trip, which the mentions cursor is kept under.
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    const blocks = await memory.promptContext(CORE);
    expect(blocks.map((block) => block.name)).toEqual(['currentDate', RECALL_BLOCK_NAME]);
    const cursorFiles = (): readonly string[] => files.paths().filter((path) => path.endsWith('/mentions.json'));
    const before = cursorFiles();
    await settle();
    for (let wait = 0; wait < 50 && cursorFiles().length === 0; wait = wait + 1) await later();
    expect([before, cursorFiles().length]).toEqual([[], 1]);
  });

  it('writes to and reads from the thread of the configured board, not one kept for another board', async () => {
    const { memory, board, files, settle } = setUp({ options: { ...OPTIONS, board: 'board-b' } });
    const kept = { 'github.com/owner/repo': { threadID: 'T-old', part: 1 }, 'board-a#github.com/owner/repo': { threadID: 'T-a', part: 1 } };
    files.write(`${DATA}/threads.json`, JSON.stringify(kept));
    await memory.promptContext(CORE);
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    await memory.promptContext(CORE);
    expect(board.calls.filter(({ name }) => name === 'create_thread' || name === 'read_thread').map(({ name, args }) => [name, args['board'] ?? args['thread_id']])).toEqual([
      ['create_thread', 'board-b'],
      ['read_thread', 'th_1'],
    ]);
    expect(JSON.parse(files.text(`${DATA}/threads.json`) ?? '')).toEqual({ ...kept, 'board-b#github.com/owner/repo': { threadID: 'th_1', part: 1 } });
  });

  it('tells a project that has not opted in how to opt in', async () => {
    const { memory } = setUp({ marker: false });
    const blocks = await memory.promptContext(CORE);
    expect(blocks.at(-1)?.text).toContain('github.com/owner/repo は記録していません');
  });

  it('tells the person how to approve a project that has only the marker, and records nothing there', async () => {
    const { memory, spool, waited, board } = setUp({ approved: false });
    const blocks = await memory.promptContext(CORE);
    expect(blocks.at(-1)?.text).toBe(unapprovedNotice('github.com/owner/repo', '/plugin/scripts/approve.ts', DATA));
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    expect([spool().length, waited.length, board.calls]).toEqual([0, 0, []]);
  });

  it('warns of a configured secret the board may refuse', async () => {
    const { memory } = setUp({ env: { BOT2CH_MEMORY_SECRET: 'x' } });
    expect((await memory.promptContext(CORE)).at(-1)?.text).toContain(SHORT_SECRET_NOTICE);
  });

  it('answers the core blocks untouched when the recall throws', async () => {
    const { memory } = setUp({ failWrites: true });
    expect(await memory.promptContext(CORE)).toEqual(expect.arrayContaining(CORE));
  });
});

describe('createModMemory, the spool', () => {
  it('has a prompt on disk by the time promptSubmit resolves', async () => {
    const { memory, spoolText } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.promptSubmit({ text: 'and test it' });
    expect([spoolText().includes('wire the mod'), spoolText().includes('and test it')]).toEqual([true, true]);
  });

  it('has every file of a patch that edits several on disk by the time toolCall resolves', async () => {
    const { memory, spoolText } = setUp();
    await memory.toolCall({ tool: 'apply_patch', input: '*** Update File: src/a.ts\n*** Update File: src/b.ts\n*** Add File: src/c.ts\n' });
    expect([spoolText().includes('src/a.ts'), spoolText().includes('src/b.ts'), spoolText().includes('src/c.ts')]).toEqual([true, true, true]);
  });

  it('has the answer, the checkout and the model on disk by the time turnComplete resolves, before the flush', async () => {
    const { memory, spoolText } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    expect([spoolText().includes('wired it'), spoolText().includes(SHA), spoolText().includes('claude-test-1')]).toEqual([true, true, true]);
  });

  it('shows an edit made through a symlink relative to the root, as the Node hook does', async () => {
    const { memory, files, spool } = setUp({ realPaths: { '/elsewhere/link/wired.ts': `${ROOT}/src/wired.ts` } });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.toolCall({ ...editCall, file_path: '/elsewhere/link/wired.ts' });
    expect(spool().map((path) => files.text(path)?.includes('"path":"src/wired.ts"'))).toEqual([true]);
  });

  it('keeps the gate a session start decided for the events that follow', async () => {
    const { memory, files, spool } = setUp();
    await memory.sessionStart();
    files.remove(`${ROOT}/.bot2ch-memory`);
    await memory.promptSubmit({ text: 'wire the mod' });
    expect(spool()).toHaveLength(1);
  });

  it('decides the gate afresh at a session start, whatever the turns cached', async () => {
    const { memory, files, spool } = setUp();
    await memory.promptSubmit({ text: 'recorded' });
    files.remove(`${ROOT}/.bot2ch-memory`);
    await memory.sessionStart();
    await memory.promptSubmit({ text: 'not recorded' });
    expect(spool().map((path) => files.text(path)?.includes('not recorded'))).toEqual([false]);
  });

  // One answer serves a turn's hooks; only the flush asks again, right before it posts.
  it('runs the marker git once per turn and once more for the flush', async () => {
    const { memory, runs, settle } = setUp();
    const lsFiles = (): number => runs.filter((run) => run.argv.includes('ls-files')).length;
    await memory.sessionStart();
    await memory.promptContext(CORE);
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.toolCall(editCall);
    await memory.turnComplete(turn);
    await settle();
    const first = lsFiles();
    await memory.promptContext(CORE);
    await memory.promptSubmit({ text: 'and test it' });
    await memory.turnComplete(turn);
    await settle();
    expect([first, lsFiles()]).toEqual([2, 4]);
  });

  // A session start shares a gate ask still under way: the engine may ask from two hooks a few ms apart.
  it('runs the marker git once when a session start comes while a prompt context still waits for git', async () => {
    const git = heldGit();
    const { memory, runs } = setUp({ gitHeld: git.held });
    const context = memory.promptContext(CORE);
    await untilGitRuns(runs);
    const start = memory.sessionStart();
    await later();
    git.release();
    await Promise.all([context, start]);
    expect(runs.filter((run) => run.argv.includes('ls-files')).length).toBe(1);
  });

  it('runs the marker git once for two session starts while the first still waits for git', async () => {
    const git = heldGit();
    const { memory, runs } = setUp({ gitHeld: git.held });
    const first = memory.sessionStart();
    await untilGitRuns(runs);
    const second = memory.sessionStart();
    await later();
    git.release();
    await Promise.all([first, second]);
    expect(runs.filter((run) => run.argv.includes('ls-files')).length).toBe(1);
  });

  it('keeps the main turn gate when a subagent turn ends inside it', async () => {
    const { memory, files, spool } = setUp();
    await memory.promptContext(CORE);
    await memory.turnComplete({ ...turn, agentId: 'agent-1' });
    files.remove(`${ROOT}/.bot2ch-memory`);
    await memory.promptSubmit({ text: 'still this turn' });
    expect(spool().map((path) => files.text(path)?.includes('still this turn'))).toEqual([true]);
  });

  it('asks again at the first event of the next turn once a turn has ended', async () => {
    const { memory, files, spool, settle } = setUp();
    await memory.promptSubmit({ text: 'recorded' });
    await memory.turnComplete(turn);
    await settle();
    files.remove(`${ROOT}/.bot2ch-memory`);
    await memory.promptSubmit({ text: 'not recorded' });
    expect(spool()).toEqual([]);
  });

  it('asks again once the gate is PROJECT_CACHE_MS old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const { memory, files, spool } = setUp();
    await memory.sessionStart();
    files.remove(`${ROOT}/.bot2ch-memory`);
    vi.setSystemTime(1_000_000 + PROJECT_CACHE_MS - 1);
    await memory.promptSubmit({ text: 'cached' });
    vi.setSystemTime(1_000_000 + PROJECT_CACHE_MS);
    await memory.promptSubmit({ text: 'asked again' });
    expect(spool().length === 1 && files.text(spool()[0] ?? '')?.includes('asked again')).toBe(false);
  });

  it('records nothing and posts nothing when the identity cannot be read, and says why', async () => {
    const { memory, settle, posts, lastFlush } = setUp({ failWritesOf: 'identity' });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    expect([posts(), lastFlush()?.outcome]).toEqual([[], 'identity-failed']);
  });
});

describe('createModMemory, the flush budget', () => {
  it('gives each board call what the budget leaves, at least 1 ms, so a slow board still answers inside it', async () => {
    const { memory, settle, posts } = setUp({ boardDelayMS: 20 });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    expect(posts()).toHaveLength(1);
  });

  it('gives the gate before the flush 5 s of git, more than a hook gets', async () => {
    // A still clock: the deadline is counted from now, and a millisecond between the two reads would take one off.
    vi.useFakeTimers({ toFake: ['Date'] });
    const { memory, settle, runs } = setUp();
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    runs.length = 0;
    await settle();
    expect(runs.filter((run) => run.argv.includes('ls-files')).map((run) => run.timeoutMs)).toEqual([5000]);
  });

  it('keeps the git of the gate inside the flush budget when the env asks for longer', async () => {
    const { memory, settle, runs } = setUp({ env: { BOT2CH_MEMORY_GIT_TIMEOUT_MS: '60000' } });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    runs.length = 0;
    await settle();
    const [gate] = runs.filter((run) => run.argv.includes('ls-files')).map((run) => run.timeoutMs ?? 0);
    expect([gate !== undefined && gate > 25_000, gate !== undefined && gate <= MOD_FLUSH_BUDGET_MS]).toEqual([true, true]);
  });

  it('starts no second batch once the batch window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const { memory, settle, posts, session } = setUp({ options: { ...OPTIONS, summarizer: 'claude' }, onSummary: (timeoutMs) => vi.setSystemTime(Date.now() + timeoutMs), failPosts: 3 });
    await memory.promptSubmit({ text: 'the turn that waits' });
    await memory.turnComplete(turn);
    await settle();
    session.id = 'sess-2';
    await memory.promptSubmit({ text: 'the turn after it' });
    await memory.turnComplete(turn);
    await settle();
    expect(posts()).toHaveLength(1);
  });
});

describe('createModMemory, the recall details', () => {
  const portal = { ...OPTIONS, portal_url: 'https://portal.example.com/mcp' };

  it('names the login script under the plugin root when asking for a login', async () => {
    const { memory } = setUp({ options: portal });
    const blocks = await memory.promptContext(CORE);
    expect(blocks.at(-1)?.text).toContain(loginNotice('notLoggedIn', '/plugin/scripts/login.ts', 'https://portal.example.com/mcp'));
  });

  it.each([
    ['no CLAUDE_PLUGIN_ROOT', { CLAUDE_PLUGIN_DATA: DATA }],
    ['an empty CLAUDE_PLUGIN_ROOT', { CLAUDE_PLUGIN_DATA: DATA, CLAUDE_PLUGIN_ROOT: '' }],
  ])('names scripts/login.ts with %s', async (_name, hookEnv) => {
    const { memory } = setUp({ options: portal, hookEnv });
    const blocks = await memory.promptContext(CORE);
    expect(blocks.at(-1)?.text).toContain(loginNotice('notLoggedIn', 'scripts/login.ts', 'https://portal.example.com/mcp'));
  });

  it('asks git, from the home directory, which posts the checkout sees within BOT2CH_MEMORY_GIT_TIMEOUT_MS', async () => {
    const { memory, settle, runs } = setUp({ env: { BOT2CH_MEMORY_GIT_TIMEOUT_MS: '700' } });
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    runs.length = 0;
    await memory.promptContext(CORE);
    const views = runs.filter((run) => !run.argv.includes('ls-files') && run.argv.startsWith('git'));
    expect([views.length > 0, views.every((run) => (run.timeoutMs ?? 0) > 0 && (run.timeoutMs ?? 0) <= 700), new Set(views.map((run) => run.cwd))]).toEqual([true, true, new Set([HOME])]);
  });

  it('asks git nothing more once the recall has spent its 8 s on the board', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_000_000);
    const slow = setUp({ onFetch: () => vi.setSystemTime(Date.now() + 4000) });
    await slow.memory.promptSubmit({ text: 'wire the mod' });
    await slow.memory.turnComplete(turn);
    await slow.settle();
    slow.runs.length = 0;
    await slow.memory.promptContext(CORE);
    expect(slow.runs.filter((run) => !run.argv.includes('ls-files') && run.argv.startsWith('git'))).toEqual([]);
  });

  it('decides the recall gate afresh once the turn before has ended', async () => {
    const { memory, files, settle } = setUp();
    await memory.promptContext(CORE);
    await memory.promptSubmit({ text: 'wire the mod' });
    await memory.turnComplete(turn);
    await settle();
    files.remove(`${ROOT}/.bot2ch-memory`);
    const blocks = await memory.promptContext(CORE);
    expect(blocks.at(-1)?.text).toContain('は記録していません');
  });

  it('saves no cursor on a first recall, with no trip yet', async () => {
    const { memory, files, settle } = setUp();
    await memory.promptContext(CORE);
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(files.paths().filter((path) => path.endsWith('/mentions.json'))).toEqual([]);
  });

  it('answers the core blocks as they came when the session cannot be read', async () => {
    const { memory } = setUp({
      onRoot: () => {
        throw new Error('no session');
      },
    });
    expect(await memory.promptContext(CORE)).toEqual(CORE);
  });
});
