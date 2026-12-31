import { describe, expect, it, vi } from 'vitest';

import { createModPlatform, MAX_RANGED_BYTES, MAX_READ_BYTES, modDataDir, MOD_ENV_NAMES, type ModHost } from './platform-mod.ts';
import type { PlatformFS, RunProcess } from './platform.ts';
import { makeRunGit } from './project.ts';
import { err, ok } from './result.ts';

type File = { readonly text: string; readonly mtimeMs: number; readonly version: number };

type WriteAnswer = { readonly isSet: boolean; readonly version: number };

const hooksError = (call: string, path: string, code: string): Error => new Error(`HooksError: bot-2ch-memory: $.fs.${call}(${path}) failed: ${code}`);

const later = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1));

const toBase64 = (text: string): string => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(''));

/** An in-memory $ whose fs calls each take a tick, as the host's do, so an unserialized read → write loses a line. */
const fakeHost = (seed: Readonly<Record<string, string>> = {}, env: Readonly<Record<string, string>> = {}, chmodExits: Readonly<Record<string, number>> = {}) => {
  const files = new Map<string, File>(Object.entries(seed).map(([path, text]) => [path, { text, mtimeMs: 1, version: 1 }]));
  const calls: string[] = [];
  const clock = { now: 1000 };
  const fileAt = (call: string, path: string): File => {
    const file = files.get(path);
    if (file === undefined) throw hooksError(call, path, 'ENOENT');
    return file;
  };
  // ifVersion writes only while the file stands at that version (0: absent); the check and the write are one step, as among the host's ifVersion calls.
  const writeFile = async (path: string, text: string, options?: { readonly ifVersion: number }): Promise<WriteAnswer> => {
    calls.push(options === undefined ? `write ${path}` : `write ${path} ifVersion ${options.ifVersion}`);
    await later();
    const version = files.get(path)?.version ?? 0;
    if (options !== undefined && options.ifVersion !== version) return { isSet: false, version };
    clock.now += 1;
    files.set(path, { text, mtimeMs: clock.now, version: version + 1 });
    return { isSet: true, version: version + 1 };
  };
  const isDir = (path: string): boolean => [...files.keys()].some((name) => name.startsWith(`${path}/`));
  const host: ModHost = {
    fs: {
      read: async (path, options) => {
        calls.push(`read ${path} ${options.as}`);
        await later();
        return { base64: toBase64(fileAt('read', path).text) };
      },
      write: async (path: string, text: string, options?: { readonly ifVersion: number }): Promise<WriteAnswer> => writeFile(path, text, options),
      rename: async (from, to) => {
        calls.push(`rename ${from} ${to}`);
        await later();
        files.set(to, fileAt('rename', from));
        files.delete(from);
      },
      remove: async (path) => {
        calls.push(`remove ${path}`);
        await later();
        fileAt('remove', path);
        files.delete(path);
      },
      list: async (path) => {
        calls.push(`list ${path}`);
        await later();
        const prefix = `${path}/`;
        return [...files.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name: name.slice(prefix.length) }));
      },
      stat: async (path, options) => {
        calls.push(options?.resolve === true ? `stat ${path} resolve` : `stat ${path}`);
        await later();
        if (!files.has(path) && isDir(path)) return { size: 0, mtimeMs: 1 };
        const file = fileAt('stat', path);
        return { size: new TextEncoder().encode(file.text).length, mtimeMs: file.mtimeMs, ...(options?.resolve === true ? { realPath: `/real${path}` } : {}) };
      },
    },
    http: { fetch: async () => ({ status: 200, ok: true, headers: {}, text: '' }) },
    process: {
      // chmod answers from chmodExits; a directory it does not name does not exist (exit 1).
      run: async (argv) => {
        calls.push(`run ${argv.join(' ')}`);
        await later();
        return { exitCode: argv[0] === 'chmod' ? (chmodExits[argv[2] ?? ''] ?? 1) : 0, stdout: '', stderr: '' };
      },
      hookEnv: async () => ({}),
    },
    env: {
      get: async (name) => {
        calls.push(`env ${name}`);
        return env[name];
      },
    },
    session: { root: async () => '/' },
    vcs: { detect: async () => null },
  };
  return { host, files, calls, writeFile, textOf: (path: string): string | undefined => files.get(path)?.text };
};

const codeOf = async (promise: Promise<unknown>): Promise<unknown> =>
  Reflect.get(
    Object(
      await promise.then(
        () => null,
        (e: unknown) => e,
      ),
    ),
    'code',
  );

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe('createModPlatform fs', () => {
  it('reads the bytes of a file through $.fs.read as bytes', async () => {
    const { host, calls } = fakeHost({ '/d/a': 'こんにちは' });
    const { fs } = await createModPlatform(host);
    expect(decode(await fs.read('/d/a'))).toBe('こんにちは');
    expect(calls.filter((call) => call.startsWith('read'))).toEqual(['read /d/a bytes']);
  });

  it('rejects a missing file with ENOENT, read from the HooksError message', async () => {
    const { host } = fakeHost();
    const { fs } = await createModPlatform(host);
    expect(await codeOf(fs.read('/d/missing'))).toBe('ENOENT');
    expect(await codeOf(fs.rename('/d/missing', '/d/b'))).toBe('ENOENT');
    expect(await codeOf(fs.remove('/d/missing'))).toBe('ENOENT');
    expect(await codeOf(fs.stat('/d/missing'))).toBe('ENOENT');
  });

  it('keeps a code the error already carries, and reads any errno the message names', async () => {
    const { host } = fakeHost();
    const coded: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject(Object.assign(new Error('x'), { code: 'EXDEV' })) } };
    const named: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject(hooksError('rename', '/a', 'EACCES')) } };
    const bare: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject(new Error('nope')) } };
    expect(await codeOf((await createModPlatform(coded)).fs.rename('/a', '/b'))).toBe('EXDEV');
    expect(await codeOf((await createModPlatform(named)).fs.rename('/a', '/b'))).toBe('EACCES');
    expect(await codeOf((await createModPlatform(bare)).fs.rename('/a', '/b'))).toBeUndefined();
  });

  it('prefers the code an error carries over an errno its message names, and leaves an error without either as it was', async () => {
    const { host } = fakeHost();
    const bareError = new Error('nope');
    const both: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject(Object.assign(new Error('$.fs.rename(/a) failed: ENOENT'), { code: 'EXDEV' })) } };
    const bare: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject(bareError) } };
    const text: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject('$.fs.rename(/a) failed: ENOENT') } };
    expect(await codeOf((await createModPlatform(both)).fs.rename('/a', '/b'))).toBe('EXDEV');
    await expect((await createModPlatform(bare)).fs.rename('/a', '/b')).rejects.toBe(bareError);
    expect(await codeOf((await createModPlatform(text)).fs.rename('/a', '/b'))).toBe('ENOENT');
  });

  it.each(['/srv/EVE/identity.json', '/srv/EVE/EACCES/EPERM/identity.json', '/srv/x failed: EPERM/identity.json', '/srv/EVE'])(
    'reads the errno after the path, whatever words the path holds: %s',
    async (path) => {
      const { host } = fakeHost();
      const { fs } = await createModPlatform(host);
      expect(await codeOf(fs.read(path))).toBe('ENOENT');
      expect(await codeOf(fs.stat(path))).toBe('ENOENT');
    },
  );

  it.each([
    '$.fs.rename: /srv/EVE/a refused: it moves a file, not a link or a directory',
    '$.fs.rename: /srv/x failed: EPERM/a refused: it moves a file, not a link or a directory',
    '$.fs.rename(/srv/EVE/a) failed: no errno code',
    '$.fs.rename refused: /srv/EVE',
  ])('leaves a refusal that names no errno as it was: %s', async (message) => {
    const { host } = fakeHost();
    const refusal = new Error(message);
    const refusing: ModHost = { ...host, fs: { ...host.fs, rename: async () => Promise.reject(refusal) } };
    await expect((await createModPlatform(refusing)).fs.rename('/a', '/b')).rejects.toBe(refusal);
  });

  it('reads a big file in ranges when its path holds a word like an errno', async () => {
    const big = `${'x'.repeat(MAX_READ_BYTES)}tail`;
    const { host } = fakeHost({ '/srv/EVE/big': big });
    const limited: ModHost = {
      ...host,
      fs: {
        ...host.fs,
        read: async (path, { offset, length = 0 }) =>
          offset === undefined
            ? Promise.reject(new Error(`bot-2ch-memory: $.fs.read: ${path} refused: the file is over the ${MAX_READ_BYTES}-byte limit`))
            : { base64: toBase64(big.slice(offset, offset + length)) },
      },
    };
    const { fs } = await createModPlatform(limited);
    expect(decode(await fs.read('/srv/EVE/big'))).toBe(big);
  });

  it('keeps the errno of a refused read of a small file, without asking its size', async () => {
    const { host, calls } = fakeHost({ '/d/a': 'x' });
    const refusing: ModHost = { ...host, fs: { ...host.fs, read: async (path) => Promise.reject(hooksError('read', path, 'EACCES')) } };
    const { fs } = await createModPlatform(refusing);
    expect(await codeOf(fs.read('/d/a'))).toBe('EACCES');
    expect(calls.filter((call) => call.startsWith('stat'))).toEqual([]);
  });

  // $.fs.read copies 4 MiB at most: a bigger file is read in ranges of 4 MiB, up to MAX_RANGED_BYTES.
  it('reads a file past the 4 MiB read limit in ranges, and refuses one past MAX_RANGED_BYTES with EFBIG', async () => {
    const big = `${'x'.repeat(MAX_READ_BYTES)}tail`;
    const { host } = fakeHost({ '/d/big': big, '/d/huge': 'h' });
    const ranges: string[] = [];
    const limited: ModHost = {
      ...host,
      fs: {
        ...host.fs,
        read: async (path, options) => {
          if (options.offset === undefined) return Promise.reject(new Error(`$.fs.read(${path}) failed: too large`));
          ranges.push(`${path} ${options.as} ${options.offset}+${options.length}`);
          return { base64: toBase64(big.slice(options.offset, options.offset + (options.length ?? 0))) };
        },
        stat: async (path) => ({ size: { '/d/huge': MAX_RANGED_BYTES + 1, '/d/max': MAX_RANGED_BYTES }[path] ?? big.length, mtimeMs: 1 }),
      },
    };
    const { fs } = await createModPlatform(limited);
    expect(decode(await fs.read('/d/big'))).toBe(big);
    expect(ranges).toEqual([`/d/big bytes 0+${MAX_READ_BYTES}`, `/d/big bytes ${MAX_READ_BYTES}+${MAX_READ_BYTES}`]);
    expect(await codeOf(fs.read('/d/huge'))).toBe('EFBIG');
    await fs.read('/d/max');
    expect(ranges.filter((range) => range.startsWith('/d/max'))).toHaveLength(MAX_RANGED_BYTES / MAX_READ_BYTES);
    expect(MAX_READ_BYTES).toBe(4 * 1024 * 1024);
  });

  it('keeps a refusal without an errno of a file within the limit as it was', async () => {
    const { host } = fakeHost({ '/d/small': 'x' });
    const reads: unknown[] = [];
    const refusing: ModHost = {
      ...host,
      fs: {
        ...host.fs,
        read: async (path, options) => {
          reads.push(options);
          return Promise.reject(new Error(`$.fs.read(${path}) failed: odd`));
        },
        stat: async (path) => ({ size: path === '/d/edge' ? MAX_READ_BYTES : 1, mtimeMs: 1 }),
      },
    };
    const { fs } = await createModPlatform(refusing);
    expect(await codeOf(fs.read('/d/small'))).toBeUndefined();
    expect(await codeOf(fs.read('/d/edge'))).toBeUndefined();
    expect(reads).toEqual([{ as: 'bytes' }, { as: 'bytes' }]);
  });

  it('writes text, and bytes as their UTF-8 text', async () => {
    const { host, textOf } = fakeHost({}, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await fs.write('/d/a', 'one', { mode: 0o600 });
    await fs.write('/d/b', new TextEncoder().encode('二'));
    expect([textOf('/d/a'), textOf('/d/b')]).toEqual(['one', '二']);
  });

  it('appends after what is there, and to a missing file', async () => {
    const { host, textOf } = fakeHost({ '/d/log': 'one\n' }, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await fs.append('/d/log', 'two\n', { mode: 0o600 });
    await fs.append('/d/new', new TextEncoder().encode('first\n'));
    expect([textOf('/d/log'), textOf('/d/new')]).toEqual(['one\ntwo\n', 'first\n']);
  });

  // The host has no append: each append is a read → write, so two at once on one path must take turns.
  it('keeps every line of appends to one path that run at once, in call order', async () => {
    const { host, textOf } = fakeHost();
    const { fs } = await createModPlatform(host);
    await Promise.all(['a\n', 'b\n', 'c\n'].map(async (line) => fs.append('/d/log', line)));
    expect(textOf('/d/log')).toBe('a\nb\nc\n');
  });

  // The spool claim renames the session file while a hook of the same process may be appending to it.
  it('renames a file only once the appends already started on it are written, so no line is written back behind the rename', async () => {
    const { host, calls, textOf } = fakeHost({ '/d/s': 'a\n' });
    const { fs } = await createModPlatform(host);
    const appended = fs.append('/d/s', 'b\n');
    while (!calls.includes('read /d/s bytes')) await later();
    await fs.rename('/d/s', '/d/f');
    await appended;
    expect([textOf('/d/s'), textOf('/d/f')]).toEqual([undefined, 'a\nb\n']);
  });

  it('goes on appending to a path after an append there failed', async () => {
    const { host, textOf, writeFile } = fakeHost();
    const failing: ModHost = {
      ...host,
      fs: { ...host.fs, write: async (path: string, text: string): Promise<WriteAnswer> => (text === 'bad' ? Promise.reject(hooksError('write', path, 'EACCES')) : writeFile(path, text)) },
    };
    const { fs } = await createModPlatform(failing);
    const [first, second] = await Promise.allSettled([fs.append('/d/log', 'bad'), fs.append('/d/log', 'good\n')]);
    expect(first?.status).toBe('rejected');
    expect(second?.status).toBe('fulfilled');
    expect(textOf('/d/log')).toBe('good\n');
  });

  it('does not hold one path behind another', async () => {
    const { host, calls } = fakeHost();
    const { fs } = await createModPlatform(host);
    await Promise.all([fs.append('/d/a', 'x'), fs.append('/d/b', 'y')]);
    expect(calls.filter((call) => !call.startsWith('env')).slice(0, 2)).toEqual(['read /d/a bytes', 'read /d/b bytes']);
  });

  it('does not append to a file it cannot read', async () => {
    const { host, textOf } = fakeHost({ '/d/log': 'kept\n' });
    const refusing: ModHost = { ...host, fs: { ...host.fs, read: async (path) => Promise.reject(hooksError('read', path, 'EACCES')) } };
    const { fs } = await createModPlatform(refusing);
    expect(await codeOf(fs.append('/d/log', 'lost\n'))).toBe('EACCES');
    expect(textOf('/d/log')).toBe('kept\n');
  });

  it('renames, removes, lists the names and stats the size and mtime', async () => {
    const { host, files } = fakeHost({ '/d/a': 'abc', '/d/b': 'é' });
    const { fs } = await createModPlatform(host);
    await fs.rename('/d/a', '/d/c');
    await fs.remove('/d/b');
    expect([...files.keys()]).toEqual(['/d/c']);
    expect(await fs.list('/d')).toEqual(['c']);
    expect(await fs.stat('/d/c')).toEqual({ size: 3, mtimeMs: 1 });
  });

  it('makes no call for mkdir and chmod: $.fs.write makes the directories, and the data dir keeps the files private', async () => {
    const { host, calls } = fakeHost();
    const { fs } = await createModPlatform(host);
    await fs.mkdir('/d/x', { mode: 0o700 });
    await fs.chmod('/d/x', 0o700);
    expect(calls.filter((call) => !call.startsWith('env'))).toEqual([]);
  });

  it('truncates to a byte length', async () => {
    const { host, textOf } = fakeHost({ '/d/a': 'あい\nう' }, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await fs.truncate('/d/a', 7);
    expect(textOf('/d/a')).toBe('あい\n');
  });

  it('sets the mtime by writing the file again, which stamps it now', async () => {
    const { host, files, textOf } = fakeHost({ '/d/a': 'keep' }, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await fs.setMtime('/d/a', 5000);
    expect(textOf('/d/a')).toBe('keep');
    expect(files.get('/d/a')?.mtimeMs).toBeGreaterThan(1);
  });

  it('refuses temp dirs and trees with ENOTSUP: only the Codex summarizer uses them', async () => {
    const { host } = fakeHost();
    const { fs } = await createModPlatform(host);
    await expect(fs.makeTempDir('x-')).rejects.toThrow('not available in a mod');
    expect(await codeOf(fs.makeTempDir('x-'))).toBe('ENOTSUP');
    expect(await codeOf(fs.removeTree('/d'))).toBe('ENOTSUP');
  });
});

// $.fs.write takes no mode and makes missing directories: a file Node writes 0600 goes only into, or below, a directory chmod 700 made the owner's alone.
describe('createModPlatform private files', () => {
  const PRIVATE = { mode: 0o600 };

  it('writes and appends a private file once chmod 700 of its directory succeeded', async () => {
    const { host, textOf, calls } = fakeHost({}, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await fs.write('/d/secret', 's', PRIVATE);
    await fs.append('/d/spool', 'line\n', PRIVATE);
    expect([textOf('/d/secret'), textOf('/d/spool')]).toEqual(['s', 'line\n']);
    expect(calls.filter((call) => call.startsWith('run'))).toEqual(['run chmod 700 /d']);
  });

  it('refuses a private file, writing nothing, when chmod fails or its directory is missing', async () => {
    const { host, textOf } = fakeHost({}, {}, { '/d': 1 });
    const { fs } = await createModPlatform(host);
    expect(await codeOf(fs.write('/d/secret', 's', PRIVATE))).toBe('EINSECURE');
    expect(await codeOf(fs.append('/d/spool', 'x', PRIVATE))).toBe('EINSECURE');
    expect(await codeOf(fs.write('/missing/secret', 's', PRIVATE))).toBe('EINSECURE');
    await expect(fs.write('/d/secret', 's', PRIVATE)).rejects.toThrow("/d is not known to be the owner's alone");
    expect([textOf('/d/secret'), textOf('/d/spool'), textOf('/missing/secret')]).toEqual([undefined, undefined, undefined]);
  });

  // $.fs.write makes spool/ with the default mode, but no one else can pass through the 0700 directory around it.
  it('writes a private file below a directory chmod 700 made private, without chmod of the directories between', async () => {
    const { host, textOf, calls } = fakeHost({}, {}, { '/d': 0 });
    const platform = await createModPlatform(host);
    expect(await platform.privateDir('/d')).toBe(true);
    await platform.fs.append('/d/spool/session-a.jsonl', 'line\n', PRIVATE);
    await platform.fs.write('/d/spool/deep/b', 's', PRIVATE);
    expect([textOf('/d/spool/session-a.jsonl'), textOf('/d/spool/deep/b')]).toEqual(['line\n', 's']);
    expect(calls.filter((call) => call.startsWith('run'))).toEqual(['run chmod 700 /d']);
  });

  it('chmods no parent to find a private one: below a directory not yet made private, the write is refused', async () => {
    const { host, textOf, calls } = fakeHost({}, {}, { '/home/u/.config/bot-2ch': 0, '/d': 1 });
    const platform = await createModPlatform(host);
    expect(await platform.privateDir('/d')).toBe(false);
    expect(await codeOf(platform.fs.write('/home/u/.config/bot-2ch/auth/portal.json', 's', PRIVATE))).toBe('EINSECURE');
    expect(await codeOf(platform.fs.write('/d/spool/a', 's', PRIVATE))).toBe('EINSECURE');
    expect([textOf('/home/u/.config/bot-2ch/auth/portal.json'), textOf('/d/spool/a')]).toEqual([undefined, undefined]);
    expect(calls.filter((call) => call.startsWith('run'))).toEqual(['run chmod 700 /d', 'run chmod 700 /home/u/.config/bot-2ch/auth', 'run chmod 700 /d/spool']);
  });

  it('counts only a directory strictly inside a private one, not a sibling that shares its name as a prefix', async () => {
    const { host, textOf } = fakeHost({}, {}, { '/d': 0 });
    const platform = await createModPlatform(host);
    await platform.privateDir('/d');
    expect(await codeOf(platform.fs.write('/d-other/a', 's', PRIVATE))).toBe('EINSECURE');
    expect(await codeOf(platform.fs.write('/d/../e/a', 's', PRIVATE))).toBe('EINSECURE');
    expect([textOf('/d-other/a'), textOf('/d/../e/a')]).toEqual([undefined, undefined]);
  });

  it('refuses a private file when chmod cannot run', async () => {
    const { host } = fakeHost();
    const failing: ModHost = { ...host, process: { ...host.process, run: async () => Promise.reject(new Error('$.process.run(chmod) failed: ENOENT')) } };
    const { fs } = await createModPlatform(failing);
    expect(await codeOf(fs.write('/d/secret', 's', PRIVATE))).toBe('EINSECURE');
  });

  it('refuses to cut or restamp a file in a directory that is not private: both write the spool again', async () => {
    const { host, textOf } = fakeHost({ '/d/spool': 'a\nb\n' }, {}, { '/d': 1 });
    const { fs } = await createModPlatform(host);
    expect(await codeOf(fs.truncate('/d/spool', 2))).toBe('EINSECURE');
    expect(await codeOf(fs.setMtime('/d/spool', 1))).toBe('EINSECURE');
    expect(textOf('/d/spool')).toBe('a\nb\n');
  });

  it('runs chmod once per directory for one platform, and again for another', async () => {
    const { host, calls } = fakeHost({}, {}, { '/d': 0, '/e': 1 });
    const first = await createModPlatform(host);
    await first.fs.write('/d/a', 'x', PRIVATE);
    await first.fs.write('/d/b', 'x', PRIVATE);
    await Promise.allSettled([first.fs.write('/e/a', 'x', PRIVATE), first.fs.write('/e/b', 'x', PRIVATE)]);
    await (await createModPlatform(host)).fs.write('/d/c', 'x', PRIVATE);
    expect(calls.filter((call) => call.startsWith('run'))).toEqual(['run chmod 700 /d', 'run chmod 700 /e', 'run chmod 700 /d']);
  });

  it('writes a file Node writes with the default mode anywhere, without chmod', async () => {
    const { host, textOf, calls } = fakeHost();
    const { fs } = await createModPlatform(host);
    await fs.write('/d/plain', '{}');
    await fs.write('/d/loose', 'x', { mode: 0o644 });
    expect([textOf('/d/plain'), textOf('/d/loose')]).toEqual(['{}', 'x']);
    expect(calls.filter((call) => call.startsWith('run'))).toEqual([]);
  });

  // On Windows POSIX modes have no effect and files inherit the parent's ACL, the same as the Node version.
  it('runs no chmod under a Windows path', async () => {
    const { host, textOf, calls } = fakeHost();
    const { fs } = await createModPlatform(host);
    await fs.write('C:\\Users\\u\\data\\identity.json', 's', PRIVATE);
    expect(textOf('C:\\Users\\u\\data\\identity.json')).toBe('s');
    expect(calls.filter((call) => call.startsWith('run'))).toEqual([]);
  });

  it('tells the gate whether a directory is private, with the same one chmod', async () => {
    const { host, calls } = fakeHost({}, {}, { '/d': 0 });
    const platform = await createModPlatform(host);
    expect(await Promise.all(['/d', '/missing', 'C:\\Users\\u', '/mnt/C:/data'].map(async (dir) => platform.privateDir(dir)))).toEqual([true, false, true, false]);
    await platform.fs.write('/d/a', 'x', PRIVATE);
    expect(calls.filter((call) => call.startsWith('run'))).toEqual(['run chmod 700 /d', 'run chmod 700 /missing', 'run chmod 700 /mnt/C:/data']);
  });
});

// The spool claim's lock: `$.fs.write(path, '', { ifVersion: 0 })` creates the file only while nothing is there.
describe('createModPlatform createWith and realPath', () => {
  it('creates the whole file with one write at version 0, in a directory made private', async () => {
    const { host, calls, textOf } = fakeHost({ '/d/a': 'x' }, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await fs.createWith('/d/b.json', '{"v":1}', { mode: 0o600 });
    expect(textOf('/d/b.json')).toBe('{"v":1}');
    expect(calls.filter((call) => !call.startsWith('env'))).toEqual(['stat /d', 'run chmod 700 /d', 'write /d/b.json ifVersion 0']);
    expect(await codeOf(fs.createWith('/d/b.json', 'other', { mode: 0o600 }))).toBe('EEXIST');
    expect(textOf('/d/b.json')).toBe('{"v":1}');
  });

  it('asks the host to resolve a path', async () => {
    const { host, calls } = fakeHost({ '/d/a': 'x' });
    const { fs } = await createModPlatform(host);
    expect(await fs.realPath('/d/a')).toBe('/real/d/a');
    expect(calls).toContain('stat /d/a resolve');
    expect(await codeOf(fs.realPath('/d/none'))).toBe('ENOENT');
  });

  it('knows no real path when the host answers none', async () => {
    const { host } = fakeHost();
    const { fs } = await createModPlatform({ ...host, fs: { ...host.fs, stat: async () => ({ size: 0, mtimeMs: 1 }) } });
    expect(await codeOf(fs.realPath('/d/a'))).toBe('ENOTSUP');
    await expect(fs.realPath('/d/a')).rejects.toThrow('/d/a: the host resolved no path');
  });
});

describe('createModPlatform createExclusive', () => {
  const PRIVATE = { mode: 0o600 };

  const createOf = (fs: PlatformFS): NonNullable<PlatformFS['createExclusive']> => {
    if (fs.createExclusive === undefined) throw new Error('the mod platform has no createExclusive');
    return fs.createExclusive;
  };

  // The gate made the data dir private first; the lock sits in spool/ below it, as the private spool files do.
  it('creates an empty file with a write at version 0, below a directory made private', async () => {
    const { host, calls, textOf } = fakeHost({ '/d/spool/a.jsonl': 'x' }, {}, { '/d': 0 });
    const platform = await createModPlatform(host);
    await platform.privateDir('/d');
    await createOf(platform.fs)('/d/spool/a.jsonl.lock', PRIVATE);
    expect(textOf('/d/spool/a.jsonl.lock')).toBe('');
    expect(calls.filter((call) => !call.startsWith('env'))).toEqual(['run chmod 700 /d', 'stat /d/spool', 'write /d/spool/a.jsonl.lock ifVersion 0']);
  });

  it('rejects EEXIST, writing nothing, when the file is already there', async () => {
    const { host, textOf } = fakeHost({ '/d/a.lock': 'held' }, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    expect(await codeOf(createOf(fs)('/d/a.lock', PRIVATE))).toBe('EEXIST');
    await expect(createOf(fs)('/d/a.lock', PRIVATE)).rejects.toThrow('/d/a.lock is already there');
    expect(textOf('/d/a.lock')).toBe('held');
  });

  it('lets exactly one of creates of one path at once resolve; the others reject EEXIST', async () => {
    const { host } = fakeHost({ '/d/a': 'x' }, {}, { '/d': 0 });
    const [first, second] = await Promise.all([createModPlatform(host), createModPlatform(host)]);
    const settled = await Promise.allSettled([createOf(first.fs)('/d/a.lock', PRIVATE), createOf(second.fs)('/d/a.lock', PRIVATE), createOf(first.fs)('/d/a.lock', PRIVATE)]);
    expect(settled.map((answer) => answer.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(await Promise.all(settled.slice(1).map(async (answer) => codeOf(answer.status === 'rejected' ? Promise.reject(answer.reason) : Promise.resolve())))).toEqual(['EEXIST', 'EEXIST']);
  });

  // ELOCKED: another ifVersion call on the name kept this one waiting too long. The spool reads EBUSY as a lock held.
  it('rejects EBUSY when the host gives up waiting its turn with ELOCKED, by message or by code', async () => {
    const { host } = fakeHost({ '/d/a': 'x' }, {}, { '/d': 0 });
    const byMessage: ModHost = { ...host, fs: { ...host.fs, write: async (path: string): Promise<WriteAnswer> => Promise.reject(hooksError('write', path, 'ELOCKED')) } };
    const byCode: ModHost = { ...host, fs: { ...host.fs, write: async (): Promise<WriteAnswer> => Promise.reject(Object.assign(new Error('kept waiting'), { code: 'ELOCKED' })) } };
    expect(await codeOf(createOf((await createModPlatform(byMessage)).fs)('/d/a.lock', PRIVATE))).toBe('EBUSY');
    await expect(createOf((await createModPlatform(byCode)).fs)('/d/a.lock', PRIVATE)).rejects.toThrow('kept waiting');
    expect(await codeOf(createOf((await createModPlatform(byCode)).fs)('/d/a.lock', PRIVATE))).toBe('EBUSY');
  });

  it('keeps any other errno the host rejects with', async () => {
    const { host } = fakeHost({ '/d/a': 'x' }, {}, { '/d': 0 });
    const refusing: ModHost = { ...host, fs: { ...host.fs, write: async (path: string): Promise<WriteAnswer> => Promise.reject(hooksError('write', path, 'EPERM')) } };
    expect(await codeOf(createOf((await createModPlatform(refusing)).fs)('/d/a.lock', PRIVATE))).toBe('EPERM');
  });

  // $.fs.write makes missing directories, so the directory is looked at first: a lock beside a spool that is gone is no lock.
  it('rejects ENOENT, writing nothing and running no chmod, when the directory is missing', async () => {
    const { host, calls, textOf } = fakeHost({}, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    expect(await codeOf(createOf(fs)('/d/spool/a.lock', PRIVATE))).toBe('ENOENT');
    expect(textOf('/d/spool/a.lock')).toBeUndefined();
    expect(calls.filter((call) => call.startsWith('run') || call.startsWith('write'))).toEqual([]);
  });

  it('refuses a private lock with EINSECURE, writing nothing, in a directory not known to be private', async () => {
    const { host, textOf } = fakeHost({ '/d/a': 'x' }, {}, { '/d': 1 });
    const { fs } = await createModPlatform(host);
    expect(await codeOf(createOf(fs)('/d/a.lock', PRIVATE))).toBe('EINSECURE');
    expect(textOf('/d/a.lock')).toBeUndefined();
  });

  it('creates a lock without the default mode anywhere, without chmod', async () => {
    const { host, calls, textOf } = fakeHost({ '/d/a': 'x' });
    const { fs } = await createModPlatform(host);
    await createOf(fs)('/d/a.lock');
    expect(textOf('/d/a.lock')).toBe('');
    expect(calls.filter((call) => call.startsWith('run'))).toEqual([]);
  });

  it('lets the next create through once the lock is removed', async () => {
    const { host } = fakeHost({ '/d/a': 'x' }, {}, { '/d': 0 });
    const { fs } = await createModPlatform(host);
    await createOf(fs)('/d/a.lock', PRIVATE);
    await fs.remove('/d/a.lock');
    await createOf(fs)('/d/a.lock', PRIVATE);
    expect(await codeOf(createOf(fs)('/d/a.lock', PRIVATE))).toBe('EEXIST');
  });
});

describe('createModPlatform http', () => {
  const answering = (reply: { status: number; ok: boolean; headers: Record<string, string>; text: string }) => {
    const { host } = fakeHost();
    const sent: { url: string; init: unknown }[] = [];
    const http: ModHost['http'] = {
      fetch: async (url, init) => {
        sent.push({ url, init });
        await later();
        return reply;
      },
    };
    return { host: { ...host, http }, sent };
  };

  it('sends through $.http.fetch without following redirects, and reads the answer as a reply', async () => {
    const { host, sent } = answering({ status: 307, ok: false, headers: { 'content-type': 'application/json', location: 'https://x' }, text: '{}' });
    const { http } = await createModPlatform(host);
    const reply = await http.fetch('https://p/mcp', { method: 'POST', headers: { a: 'b' }, body: 'x', redirect: 'manual' });
    expect(sent).toEqual([{ url: 'https://p/mcp', init: { method: 'POST', headers: { a: 'b' }, body: 'x', redirect: 'manual' } }]);
    expect([reply.status, reply.ok, reply.headers.get('Content-Type'), reply.headers.get('Location'), reply.headers.get('x-none'), await reply.text()]).toEqual([
      307,
      false,
      'application/json',
      'https://x',
      null,
      '{}',
    ]);
  });

  it('rejects with the signal: already aborted, without sending, and aborted while the answer is on its way', async () => {
    const { host, sent } = answering({ status: 200, ok: true, headers: {}, text: '' });
    const { http } = await createModPlatform(host);
    const aborted = AbortSignal.abort(new Error('gone'));
    await expect(http.fetch('https://p', { method: 'GET', redirect: 'manual', signal: aborted })).rejects.toThrow('gone');
    expect(sent).toEqual([]);
    const controller = new AbortController();
    const pending = http.fetch('https://p', { method: 'GET', redirect: 'manual', signal: controller.signal });
    controller.abort(new Error('late'));
    await expect(pending).rejects.toThrow('late');
  });

  it('answers once the reply comes when the signal never aborts', async () => {
    const { host } = answering({ status: 204, ok: true, headers: {}, text: '' });
    const { http } = await createModPlatform(host);
    expect((await http.fetch('https://p', { method: 'GET', redirect: 'manual', signal: new AbortController().signal })).status).toBe(204);
  });

  it('passes on a failed send while a signal is given', async () => {
    const { host } = fakeHost();
    const failing: ModHost = { ...host, http: { fetch: async () => Promise.reject(new Error('offline')) } };
    const { http } = await createModPlatform(failing);
    await expect(http.fetch('https://p', { method: 'GET', redirect: 'manual', signal: new AbortController().signal })).rejects.toThrow('offline');
  });

  it('sends no headers or body it was not given', async () => {
    const { host, sent } = answering({ status: 200, ok: true, headers: {}, text: '' });
    const { http } = await createModPlatform(host);
    await http.fetch('https://p', { method: 'GET', redirect: 'manual' });
    expect(sent[0]?.init).toStrictEqual({ method: 'GET', redirect: 'manual' });
  });
});

describe('createModPlatform process', () => {
  it('runs through $.process.run and answers the exit code and stdout', async () => {
    const { host } = fakeHost();
    const seen: unknown[] = [];
    const run: ModHost['process']['run'] = async (argv, init) => {
      seen.push({ argv, init });
      return { exitCode: 1, stdout: 'out', stderr: 'err' };
    };
    const { process } = await createModPlatform({ ...host, process: { ...host.process, run } });
    expect(await process.run(['git', 'ls-files'], { cwd: '/r', timeoutMS: 1500, stdin: 'in', env: { A: 'b' }, addEnv: { C: 'd' }, withoutEnv: new Set(['GIT_DIR']) })).toEqual(
      ok({ exitCode: 1, stdout: 'out' }),
    );
    expect(await process.run(['git'], { cwd: '/r', timeoutMS: 10 })).toEqual(ok({ exitCode: 1, stdout: 'out' }));
    expect(await process.run(['claude'], { cwd: '/r', timeoutMS: 10, env: { A: 'b' } })).toEqual(ok({ exitCode: 1, stdout: 'out' }));
    expect(seen).toStrictEqual([
      { argv: ['git', 'ls-files'], init: { cwd: '/r', timeoutMs: 1500, stdin: 'in', env: { A: 'b', C: 'd' } } },
      { argv: ['git'], init: { cwd: '/r', timeoutMs: 10 } },
      { argv: ['claude'], init: { cwd: '/r', timeoutMs: 10, env: { A: 'b' } } },
    ]);
  });

  // $.process.run lays env over the host's own, so a name to drop is honoured only when the host does not set it.
  it('refuses to run, and starts nothing, while the host sets a name it must drop', async () => {
    const seen: unknown[] = [];
    const { host } = fakeHost({}, { GIT_DIR: '/elsewhere/.git' });
    const run: ModHost['process']['run'] = async (argv) => {
      seen.push(argv);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const { process } = await createModPlatform({ ...host, process: { ...host.process, run } });
    expect(await process.run(['git', 'ls-files'], { cwd: '/r', timeoutMS: 1500, withoutEnv: new Set(['GIT_WORK_TREE', 'GIT_DIR']) })).toEqual(
      err({ kind: 'failed', message: 'GIT_DIR is set and a mod cannot drop it from git' }),
    );
    expect(await process.run(['git'], { cwd: '/r', timeoutMS: 1500, withoutEnv: new Set(['GIT_DIR']), env: { GIT_DIR: '' } })).toEqual(
      err({ kind: 'failed', message: 'GIT_DIR is set and a mod cannot drop it from git' }),
    );
    expect(seen).toEqual([]);
  });

  it.each(['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_LITERAL_PATHSPECS', 'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS'])(
    'starts no git of the gate while the host sets %s',
    async (name) => {
      const { host, calls } = fakeHost({}, { [name]: '1' });
      const platform = await createModPlatform(host);
      const runGit = makeRunGit({ run: platform.process.run, now: platform.clock.now, outside: '/home/u' }, Date.now() + 1500);
      expect(await runGit('/r', ['ls-files'])).toEqual(err({ kind: 'failed', message: `${name} is set and a mod cannot drop it from git` }));
      expect(calls.filter((call) => call.startsWith('run '))).toEqual([]);
    },
  );

  // Every name the gate's git drops must be one the mod reads, or no marker could ever be checked.
  it("runs the gate's git when the host sets none of the names it drops", async () => {
    const { host } = fakeHost();
    const run = vi.fn<ModHost['process']['run']>(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const platform = await createModPlatform({ ...host, process: { ...host.process, run } });
    const runGit = makeRunGit({ run: platform.process.run, now: platform.clock.now, outside: '/home/u' }, Date.now() + 1500);
    expect(await runGit('/r', ['ls-files'])).toEqual(ok({ exitCode: 0, stdout: '' }));
    expect(run.mock.calls).toEqual([
      [
        ['git', '-C', '/r', '-c', 'core.fsmonitor=false', 'ls-files'],
        { cwd: '/home/u', timeoutMs: expect.any(Number), env: { GIT_ALLOW_PROTOCOL: expect.stringMatching(/^[0-9a-f-]{36}$/), GIT_NO_LAZY_FETCH: '1' } },
      ],
    ]);
  });

  // This code is public: a repository could name its transport after a fixed value.
  it('allows git a transport name no repository can know', async () => {
    const allowed: unknown[] = [];
    const run: RunProcess = async (_argv, init) => {
      allowed.push(init.addEnv?.['GIT_ALLOW_PROTOCOL']);
      return ok({ exitCode: 0, stdout: '' });
    };
    const runGit = makeRunGit({ run, now: Date.now, outside: '/home/u' }, Date.now() + 1500);
    await runGit('/r', ['ls-files']);
    await runGit('/r', ['ls-files']);
    expect(new Set(allowed).size).toBe(2);
  });

  it('refuses to run when it cannot read a name it must drop', async () => {
    const { host } = fakeHost();
    const { process } = await createModPlatform(host);
    expect(await process.run(['git'], { cwd: '/r', timeoutMS: 1500, withoutEnv: new Set(['GIT_DIR', 'SOME_OTHER']) })).toEqual(
      err({ kind: 'failed', message: 'SOME_OTHER is not read by the mod, so it cannot be dropped from git' }),
    );
  });

  it('reads a rejection that names the timeout as a timeout, and any other as failed', async () => {
    const { host } = fakeHost();
    const failing = (message: string): ModHost => ({ ...host, process: { ...host.process, run: async () => Promise.reject(new Error(message)) } });
    const timedOut = await createModPlatform(failing('$.process.run(git) failed: timed out after 1500 ms'));
    const unstarted = await createModPlatform(failing('$.process.run(git) failed: ENOENT'));
    expect(await timedOut.process.run(['git'], { cwd: '/r', timeoutMS: 1500 })).toEqual(err({ kind: 'timeout' }));
    expect(await unstarted.process.run(['git'], { cwd: '/r', timeoutMS: 1500 })).toEqual(err({ kind: 'failed', message: '$.process.run(git) failed: ENOENT' }));
    for (const message of ['timeout', 'Timed out', 'TIMEDOUT'])
      expect(await (await createModPlatform(failing(message))).process.run(['git'], { cwd: '/r', timeoutMS: 1 })).toEqual(err({ kind: 'timeout' }));
  });
});

describe('createModPlatform env, home and clock', () => {
  it('reads each name of its table once, by that literal name, and nothing else', async () => {
    const { host, calls } = fakeHost({}, { BOT2CH_MEMORY_DISABLED: '1', BOT2CH_URL: 'https://b', OTHER: 'x' });
    const { env } = await createModPlatform(host);
    expect(calls).toEqual(MOD_ENV_NAMES.map((name) => `env ${name}`));
    expect([env.get('BOT2CH_MEMORY_DISABLED'), env.get('BOT2CH_URL'), env.get('OTHER'), env.get('BOT2CH_PORTAL_URL')]).toEqual(['1', 'https://b', undefined, undefined]);
  });

  it('answers every name of its table with its value, and nothing for a name an object has of its own', async () => {
    const values = Object.fromEntries(MOD_ENV_NAMES.map((name) => [name, `v-${name}`]));
    const { env } = await createModPlatform(fakeHost({}, values).host);
    expect(MOD_ENV_NAMES.map((name) => env.get(name))).toEqual(MOD_ENV_NAMES.map((name) => `v-${name}`));
    expect([env.get('toString'), env.get('constructor')]).toEqual([undefined, undefined]);
  });

  it('carries the names the config and the git deadline read', () => {
    expect([...MOD_ENV_NAMES].sort()).toEqual(
      [
        'BOT2CH_CLIENT_ID',
        'BOT2CH_CLIENT_SECRET',
        'BOT2CH_MEMORY_BOARD',
        'BOT2CH_MEMORY_DISABLED',
        'BOT2CH_MEMORY_GIT_TIMEOUT_MS',
        'BOT2CH_MEMORY_INCLUDE',
        'BOT2CH_MEMORY_NAME',
        'BOT2CH_MEMORY_SECRET',
        'BOT2CH_MEMORY_SUMMARIZER',
        'BOT2CH_PORTAL_URL',
        'BOT2CH_TOOL_PREFIX',
        'BOT2CH_URL',
        'GIT_COMMON_DIR',
        'GIT_DIR',
        'GIT_GLOB_PATHSPECS',
        'GIT_ICASE_PATHSPECS',
        'GIT_INDEX_FILE',
        'GIT_LITERAL_PATHSPECS',
        'GIT_NOGLOB_PATHSPECS',
        'GIT_OBJECT_DIRECTORY',
        'GIT_WORK_TREE',
        'HOME',
        'USERPROFILE',
      ].sort(),
    );
  });

  it('takes home from HOME, else USERPROFILE (Windows), else empty', async () => {
    const home = async (env: Record<string, string>): Promise<string> => (await createModPlatform(fakeHost({}, env).host)).home;
    expect(await home({ HOME: '/home/u', USERPROFILE: 'C:\\Users\\u' })).toBe('/home/u');
    expect(await home({ HOME: '', USERPROFILE: 'C:\\Users\\u' })).toBe('C:\\Users\\u');
    expect(await home({})).toBe('');
  });

  it('tells the time with Date.now', async () => {
    const { clock } = await createModPlatform(fakeHost().host);
    expect(clock.now).toBe(Date.now);
  });
});

describe('modDataDir', () => {
  it('is the hook env CLAUDE_PLUGIN_DATA, the 0.3.0 command hook data dir, or null without one', async () => {
    const { host } = fakeHost();
    const withData = (value: Readonly<Record<string, string>>): ModHost => ({ ...host, process: { ...host.process, hookEnv: async () => value } });
    expect(await modDataDir(withData({ CLAUDE_PLUGIN_DATA: '/p/data/bot-2ch-memory-bot-2ch' }))).toBe('/p/data/bot-2ch-memory-bot-2ch');
    expect(await modDataDir(withData({ CLAUDE_PLUGIN_DATA: '' }))).toBeNull();
    expect(await modDataDir(withData({}))).toBeNull();
  });
});
