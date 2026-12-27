import { joinPath } from './path.ts';
import type { PlatformFS } from './platform.ts';
import { fromPromise } from './result.ts';
import { fieldOf, isPostNo, sha16 } from './values.ts';

// Which post of a thread holds a request whole, so that later records of the same request can name it.

type Note = { readonly hash: string; readonly threadID: string; readonly no: number };
type Notes = ReadonlyMap<string, readonly Note[]>;
type Asked = { readonly request: string; readonly threadID: string };

/** Per project, the last used first: scheduled checks interleave with other work. */
export const MAX_NOTES = 20;

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const notesFile = (dataDir: string): string => joinPath(dataDir, 'requests.json');

const toNote = (value: unknown): readonly Note[] => {
  const hash = fieldOf(value, 'hash');
  const threadID = fieldOf(value, 'threadID');
  const no = fieldOf(value, 'no');
  return typeof hash === 'string' && typeof threadID === 'string' && isPostNo(no) ? [{ hash, threadID, no }] : [];
};

/** A missing or broken file, or note, holds none. */
const readNotes = async (fs: PlatformFS, dataDir: string): Promise<Notes> => {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(await fs.read(notesFile(dataDir))));
    return new Map(Object.entries(Object(parsed)).map(([key, notes]) => [key, Array.isArray(notes) ? notes.flatMap(toNote) : []]));
  } catch {
    return new Map();
  }
};

const writeNotes = async (fs: PlatformFS, dataDir: string, notes: Notes): Promise<void> => {
  const temp = joinPath(dataDir, `.requests-${crypto.randomUUID()}.tmp`);
  await fs.mkdir(dataDir, { mode: DIR_MODE });
  await fs.write(temp, JSON.stringify(Object.fromEntries(notes)), { mode: FILE_MODE });
  await fs.rename(temp, notesFile(dataDir));
};

const isOf =
  ({ request, threadID }: Asked) =>
  (note: Note): boolean =>
    note.hash === sha16(request) && note.threadID === threadID;

/** The post of the thread that holds the request whole; null when none is known. */
export const notedPost = async (fs: PlatformFS, dataDir: string, key: string, asked: Asked): Promise<number | null> => (await readNotes(fs, dataDir)).get(key)?.find(isOf(asked))?.no ?? null;

/** Only a cache: without the note, the request is written whole once more. */
export const noteRequest = async (fs: PlatformFS, dataDir: string, key: string, { no, ...asked }: Asked & { readonly no: number }): Promise<void> => {
  const notes = await readNotes(fs, dataDir);
  const others = (notes.get(key) ?? []).filter((note) => !isOf(asked)(note));
  const mine = [{ hash: sha16(asked.request), threadID: asked.threadID, no }, ...others].slice(0, MAX_NOTES);
  await fromPromise(writeNotes(fs, dataDir, new Map([...notes, [key, mine]])), String);
};
