import { dirName, within } from './path.ts';
import type { FileOptions, HttpFetch, HttpReply, Platform, PlatformFS, RunProcess } from './platform.ts';
import { err, fromPromise, ok } from './result.ts';
import { fieldOf } from './values.ts';

// `claude plugin validate` reads `$` the engine's way: spelled `$.noun.method(...)` at each call, followed past an import
// only into a function declaration. The functions given the host are declarations for that, and never pass a noun on.

/** The part of a mod's `$` this plugin uses, written here: the engine's own types are not visible to the repo's tsgo. */
export interface ModHost {
  readonly fs: {
    readonly read: (path: string, options: { readonly as: 'bytes'; readonly offset?: number; readonly length?: number }) => Promise<{ readonly base64: string }>;
    /** With ifVersion it writes only while the file stands at that version (0: absent): atomic among ifVersion calls alone. */
    readonly write: {
      (path: string, text: string): Promise<unknown>;
      (path: string, text: string, options: { readonly ifVersion: number }): Promise<{ readonly isSet: boolean; readonly version: number }>;
    };
    readonly rename: (from: string, to: string) => Promise<void>;
    readonly remove: (path: string) => Promise<void>;
    readonly list: (path: string) => Promise<readonly { readonly name: string }[]>;
    /** With resolve it answers the path with every symlink followed too. */
    readonly stat: (path: string, options?: { readonly resolve: true }) => Promise<{ readonly size: number; readonly mtimeMs: number; readonly realPath?: string }>;
  };
  readonly http: {
    readonly fetch: (
      url: string,
      init: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string; readonly redirect?: 'manual' },
    ) => Promise<{ readonly status: number; readonly ok: boolean; readonly headers: Record<string, string>; readonly text: string }>;
  };
  readonly process: {
    readonly run: (
      argv: readonly string[],
      init?: { readonly cwd?: string; readonly env?: Record<string, string>; readonly stdin?: string; readonly timeoutMs?: number },
    ) => Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }>;
    readonly hookEnv: () => Promise<Readonly<Record<string, string | undefined>>>;
  };
  readonly env: { readonly get: (name: string) => Promise<string | undefined> };
  /** The folder the session started in; a shell `cd` does not move it. */
  readonly session: { readonly root: () => Promise<string> };
  /** The checkout a path is in, read without starting git: a worktree's own root, with its main checkout beside it. */
  readonly vcs: { readonly detect: (request: { readonly path: string }) => Promise<VcsCheckout | null> };
}

/** What `$.vcs.detect` answers: branch is null on a detached HEAD, mainRoot names a worktree's main checkout. */
export type VcsCheckout = {
  readonly vcs: string;
  readonly root: string;
  readonly mainRoot: string | null;
  readonly revision: string | null;
  readonly branch: string | null;
  readonly remote: string | null;
};

const WINDOWS_PATH = /^[A-Za-z]:[\\/]/;

/** A file Node writes owner-only (0600): identity, the Portal login, the spool. */
const isPrivateFile = (options: FileOptions | undefined): boolean => options?.mode !== undefined && (options.mode & 0o077) === 0;

/** Whether a directory is the owner's alone, asked once per directory for one platform. */
export type PrivateDirs = (dir: string) => Promise<boolean>;

/** Whether any of the answers so far made a directory holding dir private; none is asked anew. */
const insideAnswered = async (asked: ReadonlyMap<string, Promise<boolean>>, dir: string): Promise<boolean> => {
  const holding = [...asked].filter(([known]) => within(known, dir) !== null).map(([, answer]) => answer);
  return holding.reduce<Promise<boolean>>(async (found, answer) => (await found) || answer, Promise.resolve(false));
};

// $ tells no mode and has no chmod, so chmod 700 runs once: exit 0 is private. A missing directory fails it.
// Below a directory chmod made private (spool/ in the data dir), $.fs.write may make the rest: no one else can pass through.
// A Windows path counts as private, as in the Node version: POSIX modes have no effect there and files inherit the parent's ACL.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function modPrivateDirs(host: ModHost): PrivateDirs {
  let asked: ReadonlyMap<string, Promise<boolean>> = new Map();
  const chmod = async (dir: string): Promise<boolean> => {
    const answer = await fromPromise(host.process.run(['chmod', '700', dir]), String);
    return answer.ok && answer.value.exitCode === 0;
  };
  return async (dir) => {
    if (WINDOWS_PATH.test(dir)) return true;
    if (await insideAnswered(asked, dir)) return true;
    const known = asked.get(dir) ?? chmod(dir);
    asked = new Map([...asked, [dir, known]]);
    return known;
  };
}

const ensurePrivateDir = async (privateDir: PrivateDirs, path: string): Promise<void> => {
  const dir = dirName(path);
  if (!(await privateDir(dir))) throw coded(`${dir} is not known to be the owner's alone`, 'EINSECURE');
};

/** What one `$.fs.read` copies at most. */
export const MAX_READ_BYTES = 4 * 1024 * 1024;

/** What a ranged read gathers at most: a spool past this is not read in one claim. */
export const MAX_RANGED_BYTES = 64 * 1024 * 1024;

/** The variables the config and the git deadline read, the repository ones git must not inherit, and the two a home directory comes from. */
export const MOD_ENV_NAMES = [
  'BOT2CH_MEMORY_DISABLED',
  'BOT2CH_URL',
  'BOT2CH_PORTAL_URL',
  'BOT2CH_TOOL_PREFIX',
  'BOT2CH_MEMORY_BOARD',
  'BOT2CH_MEMORY_NAME',
  'BOT2CH_MEMORY_SUMMARIZER',
  'BOT2CH_MEMORY_INCLUDE',
  'BOT2CH_MEMORY_SECRET',
  'BOT2CH_CLIENT_ID',
  'BOT2CH_CLIENT_SECRET',
  'BOT2CH_MEMORY_GIT_TIMEOUT_MS',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS',
  'GIT_NOGLOB_PATHSPECS',
  'GIT_ICASE_PATHSPECS',
  'HOME',
  'USERPROFILE',
] as const;

type ModEnv = Readonly<Record<(typeof MOD_ENV_NAMES)[number], string | undefined>>;

/** The host ends a failure with its errno, after the path: `$.fs.read(/d/a) failed: ENOENT`. The path may hold any word. */
const ERRNO = / failed: (E[A-Z]{2,})$/;

const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code });

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const hasCode = (e: unknown): boolean => typeof fieldOf(e, 'code') === 'string';

/** The host's HooksError names the errno only in its message; Node's callers read `code`. */
const withCode = (e: unknown): unknown => {
  if (hasCode(e)) return e;
  const code = ERRNO.exec(messageOf(e))?.[1];
  return code === undefined ? e : coded(messageOf(e), code);
};

const mapped = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await call();
  } catch (e) {
    throw withCode(e);
  }
};

/** ELOCKED: another ifVersion call on the name kept this one waiting too long, which the spool reads as EBUSY: a lock held. */
const createdAtZero = async <T>(call: () => Promise<T>): Promise<T> => {
  try {
    return await mapped(call);
  } catch (e) {
    throw fieldOf(e, 'code') === 'ELOCKED' ? coded(messageOf(e), 'EBUSY') : e;
  }
};

const notSupported = async (): Promise<never> => Promise.reject(coded('not available in a mod', 'ENOTSUP'));

const fromBase64 = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

const textOf = (data: string | Uint8Array): string => (typeof data === 'string' ? data : new TextDecoder().decode(data));

const isMissing = (e: unknown): boolean => fieldOf(e, 'code') === 'ENOENT';

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function readRange(host: ModHost, path: string, offset: number): Promise<Uint8Array> {
  return fromBase64((await mapped(async () => host.fs.read(path, { as: 'bytes', offset, length: MAX_READ_BYTES }))).base64);
}

// One 4 MiB range after another; the ranges together are the file.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function readRanges(host: ModHost, path: string, size: number): Promise<Uint8Array> {
  const offsets = Array.from({ length: Math.ceil(size / MAX_READ_BYTES) }, (_, i) => i * MAX_READ_BYTES);
  const parts = await offsets.reduce<Promise<readonly Uint8Array[]>>(async (read, offset) => [...(await read), await readRange(host, path, offset)], Promise.resolve([]));
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((at, part) => {
    whole.set(part, at);
    return at + part.length;
  }, 0);
  return whole;
}

// A read the host refuses without an errno is told apart from a broken file by its size: past 4 MiB it is read in ranges.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function readBytes(host: ModHost, path: string): Promise<Uint8Array> {
  try {
    return fromBase64((await host.fs.read(path, { as: 'bytes' })).base64);
  } catch (e) {
    const error = withCode(e);
    if (hasCode(error)) throw error;
    const { size } = await mapped(async () => host.fs.stat(path));
    if (size <= MAX_READ_BYTES) throw e;
    if (size > MAX_RANGED_BYTES) throw coded(messageOf(e), 'EFBIG');
    return readRanges(host, path, size);
  }
}

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function readTextOrEmpty(host: ModHost, path: string): Promise<string> {
  try {
    return textOf(await readBytes(host, path));
  } catch (e) {
    if (isMissing(e)) return '';
    throw e;
  }
}

// The earlier append already rejected to its own caller; the next one goes on regardless.
const settle = async (previous: Promise<unknown> | undefined): Promise<void> => {
  try {
    await previous;
  } catch {
    // Already answered to the append that failed.
  }
};

/** Runs work on a path after the work already queued there, whether that failed or not. */
type Serial = <T>(path: string, work: () => Promise<T>) => Promise<T>;

const createSerial = (): Serial => {
  let tails: ReadonlyMap<string, Promise<unknown>> = new Map();
  return async (path, work) => {
    const previous = tails.get(path);
    const next = (async () => {
      await settle(previous);
      return work();
    })();
    tails = new Map([...tails, [path, next]]);
    return next;
  };
};

/** $.fs has no append: each one is a read → write, and those to one path wait for each other. */
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function modAppend(host: ModHost, privateDir: PrivateDirs, serial: Serial): PlatformFS['append'] {
  return async (path, data, options) =>
    serial(path, async () => {
      if (isPrivateFile(options)) await ensurePrivateDir(privateDir, path);
      const before = await readTextOrEmpty(host, path);
      await mapped(async () => host.fs.write(path, before + textOf(data)));
    });
}

// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function modFS(host: ModHost, privateDir: PrivateDirs): PlatformFS {
  const serial = createSerial();
  const write = async (path: string, data: string | Uint8Array, options?: FileOptions): Promise<void> => {
    if (isPrivateFile(options)) await ensurePrivateDir(privateDir, path);
    await mapped(async () => host.fs.write(path, textOf(data)));
  };
  // Only the spool is cut or restamped, and it is written owner-only.
  const rewrite = async (path: string, data: Uint8Array): Promise<void> => {
    await ensurePrivateDir(privateDir, path);
    await mapped(async () => host.fs.write(path, textOf(data)));
  };
  // $.fs.write makes missing directories, so the directory is looked at first, as Node's 'wx' rejects ENOENT.
  const createWith = async (path: string, text: string, options?: FileOptions): Promise<void> => {
    await mapped(async () => host.fs.stat(dirName(path)));
    if (isPrivateFile(options)) await ensurePrivateDir(privateDir, path);
    const answer = await createdAtZero(async () => host.fs.write(path, text, { ifVersion: 0 }));
    if (!answer.isSet) throw coded(`${path} is already there`, 'EEXIST');
  };
  return {
    read: async (path) => readBytes(host, path),
    write,
    createExclusive: async (path, options) => createWith(path, '', options),
    createWith,
    append: modAppend(host, privateDir, serial),
    // An append under way would otherwise write the old lines back to the name the claim just took them from.
    rename: async (from, to) => serial(from, async () => mapped(async () => host.fs.rename(from, to))),
    remove: async (path) => mapped(async () => host.fs.remove(path)),
    removeTree: notSupported,
    list: async (dir) => (await mapped(async () => host.fs.list(dir))).map((entry) => entry.name),
    stat: async (path) => {
      const info = await mapped(async () => host.fs.stat(path));
      return { size: info.size, mtimeMs: info.mtimeMs };
    },
    realPath: async (path) => {
      const { realPath } = await mapped(async () => host.fs.stat(path, { resolve: true }));
      if (realPath === undefined) throw coded(`${path}: the host resolved no path`, 'ENOTSUP');
      return realPath;
    },
    mkdir: async () => undefined,
    makeTempDir: notSupported,
    chmod: async () => undefined,
    truncate: async (path, length) => rewrite(path, (await readBytes(host, path)).subarray(0, length)),
    setMtime: async (path) => rewrite(path, await readBytes(host, path)),
  };
}

const toReply = (answer: { readonly status: number; readonly ok: boolean; readonly headers: Readonly<Record<string, string>>; readonly text: string }): HttpReply => ({
  status: answer.status,
  ok: answer.ok,
  headers: { get: (name) => answer.headers[name.toLowerCase()] ?? null },
  text: async () => answer.text,
});

/** The answer, or the signal's reason once it aborts first. */
const untilAborted = async <T>(sent: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
    void (async () => {
      try {
        resolve(await sent);
      } catch (e) {
        reject(e);
      }
    })();
  });

/** $.http.fetch takes no signal, so the signal races the answer. `redirect: 'manual'` answers a 3xx as it is and sends nothing on. */
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function modFetch(host: ModHost): HttpFetch {
  return async (url, init) => {
    if (init.signal?.aborted === true) throw init.signal.reason;
    const sent = host.http.fetch(url, {
      method: init.method,
      redirect: init.redirect,
      ...(init.headers === undefined ? {} : { headers: { ...init.headers } }),
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    return toReply(await (init.signal === undefined ? sent : untilAborted(sent, init.signal)));
  };
}

const TIMED_OUT = /timed? ?out/i;

/** Why a name withoutEnv drops would still reach the child, or null when the host does not set any. */
const undroppable = (env: ModEnv, names: ReadonlySet<string> | undefined): string | null => {
  const blocked = [...(names ?? [])].find((name) => !Object.hasOwn(env, name) || Reflect.get(env, name) !== undefined);
  if (blocked === undefined) return null;
  return Object.hasOwn(env, blocked) ? `${blocked} is set and a mod cannot drop it from git` : `${blocked} is not read by the mod, so it cannot be dropped from git`;
};

/** $.process.run's env is laid over the host's own, so withoutEnv cannot drop a name: a run that needs one dropped fails unstarted. */
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
function modRun(host: ModHost, env: ModEnv): RunProcess {
  return async (argv, init) => {
    const blocked = undroppable(env, init.withoutEnv);
    if (blocked !== null) return err({ kind: 'failed', message: blocked });
    try {
      const answer = await host.process.run(argv, {
        cwd: init.cwd,
        timeoutMs: init.timeoutMS,
        ...(init.stdin === undefined ? {} : { stdin: init.stdin }),
        ...(init.env === undefined && init.addEnv === undefined ? {} : { env: { ...init.env, ...init.addEnv } }),
      });
      return ok({ exitCode: answer.exitCode, stdout: answer.stdout });
    } catch (e) {
      return TIMED_OUT.test(messageOf(e)) ? err({ kind: 'timeout' }) : err({ kind: 'failed', message: messageOf(e) });
    }
  };
}

// validate refuses a $.env.get whose name is not a literal: one call per name, one after another.
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
async function readModEnv(host: ModHost): Promise<ModEnv> {
  return {
    BOT2CH_MEMORY_DISABLED: await host.env.get('BOT2CH_MEMORY_DISABLED'),
    BOT2CH_URL: await host.env.get('BOT2CH_URL'),
    BOT2CH_PORTAL_URL: await host.env.get('BOT2CH_PORTAL_URL'),
    BOT2CH_TOOL_PREFIX: await host.env.get('BOT2CH_TOOL_PREFIX'),
    BOT2CH_MEMORY_BOARD: await host.env.get('BOT2CH_MEMORY_BOARD'),
    BOT2CH_MEMORY_NAME: await host.env.get('BOT2CH_MEMORY_NAME'),
    BOT2CH_MEMORY_SUMMARIZER: await host.env.get('BOT2CH_MEMORY_SUMMARIZER'),
    BOT2CH_MEMORY_INCLUDE: await host.env.get('BOT2CH_MEMORY_INCLUDE'),
    BOT2CH_MEMORY_SECRET: await host.env.get('BOT2CH_MEMORY_SECRET'),
    BOT2CH_CLIENT_ID: await host.env.get('BOT2CH_CLIENT_ID'),
    BOT2CH_CLIENT_SECRET: await host.env.get('BOT2CH_CLIENT_SECRET'),
    BOT2CH_MEMORY_GIT_TIMEOUT_MS: await host.env.get('BOT2CH_MEMORY_GIT_TIMEOUT_MS'),
    GIT_DIR: await host.env.get('GIT_DIR'),
    GIT_WORK_TREE: await host.env.get('GIT_WORK_TREE'),
    GIT_INDEX_FILE: await host.env.get('GIT_INDEX_FILE'),
    GIT_COMMON_DIR: await host.env.get('GIT_COMMON_DIR'),
    GIT_OBJECT_DIRECTORY: await host.env.get('GIT_OBJECT_DIRECTORY'),
    GIT_LITERAL_PATHSPECS: await host.env.get('GIT_LITERAL_PATHSPECS'),
    GIT_GLOB_PATHSPECS: await host.env.get('GIT_GLOB_PATHSPECS'),
    GIT_NOGLOB_PATHSPECS: await host.env.get('GIT_NOGLOB_PATHSPECS'),
    GIT_ICASE_PATHSPECS: await host.env.get('GIT_ICASE_PATHSPECS'),
    HOME: await host.env.get('HOME'),
    USERPROFILE: await host.env.get('USERPROFILE'),
  };
}

const nonEmpty = (value: string | undefined): string | undefined => (value === '' ? undefined : value);

const envGetter =
  (env: ModEnv) =>
  (name: string): string | undefined =>
    Object.hasOwn(env, name) ? Reflect.get(env, name) : undefined;

/** A mod's Platform, and the check the gate makes of the data dir before anything is recorded. */
export type ModPlatform = Platform & { readonly privateDir: PrivateDirs };

/** The Platform on a mod's `$`. The env is read once here: the core reads it synchronously. */
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
export async function createModPlatform(host: ModHost): Promise<ModPlatform> {
  const env = await readModEnv(host);
  const privateDir = modPrivateDirs(host);
  return {
    privateDir,
    fs: modFS(host, privateDir),
    http: { fetch: modFetch(host) },
    process: { run: modRun(host, env) },
    clock: { now: Date.now },
    env: { get: envGetter(env) },
    home: nonEmpty(env.HOME) ?? nonEmpty(env.USERPROFILE) ?? '',
  };
}

/** The data dir the 0.3.0 command hook used, so its identity and pending spool carry over. Not in `$.env`. */
// oxlint-disable-next-line func-style -- validate follows $ past an import only into a function declaration
export async function modDataDir(host: { readonly process: Pick<ModHost['process'], 'hookEnv'> }): Promise<string | null> {
  return nonEmpty((await host.process.hookEnv())['CLAUDE_PLUGIN_DATA']) ?? null;
}
