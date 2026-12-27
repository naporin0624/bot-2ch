import { chunksOf } from '../../packages/domain/src/embedding-text';
import { parseReplyRefs } from '../../packages/domain/src/markdown-policy';
import { resolveAuthor } from '../../packages/domain/src/trip';
import type { TripHMAC } from '../../packages/domain/src/trip';
import { toPlainText } from '../../packages/domain/src/ui-spec/plain-text';
import { AUTHORS, BOARDS } from './seed';
import type { SeedThread } from './seed';

// What the model reads of each post, in the forms that issue #214 compares. The server embeds `title` since then.

export type Entry = { readonly id: string; readonly board: string; readonly title: string; readonly text: string; readonly answered: string | undefined };

const replied = ({ title, answered }: Entry): readonly string[] => [title, ...(answered === undefined ? [] : [answered])];

/** What stands in front of every chunk of a post, once per vector of the chunk. */
const CONTEXTS = {
  bare: () => [[]],
  title: ({ title }) => [[title]],
  'board-title': ({ board, title }) => [[`${board} / ${title}`]],
  'title-reply': (entry) => [replied(entry)],
  'board-title-reply': (entry) => [replied({ ...entry, title: `${entry.board} / ${entry.title}` })],
  // Added after the first results were seen: two vectors per chunk, of which the nearer one counts.
  'bare and title-reply': (entry) => [[], replied(entry)],
} as const satisfies Readonly<Record<string, (entry: Entry) => readonly (readonly string[])[]>>;
export type Variant = keyof typeof CONTEXTS;
export const VARIANTS = Object.keys(CONTEXTS) as readonly Variant[];

const ANSWERED_CHARS = 100;

export const textsOf = (variant: Variant, entry: Entry): readonly string[] => chunksOf(entry.text).flatMap((chunk) => CONTEXTS[variant](entry).map((context) => [...context, chunk].join('\n')));

const tripsOf = async (hmac: TripHMAC): Promise<ReadonlyMap<string, string>> => {
  const trips = new Map<string, string>();
  for (const [key, raw] of Object.entries(AUTHORS)) trips.set(key, (await resolveAuthor(raw, hmac)).map(({ trip }) => trip ?? '').unwrapOr(''));
  return trips;
};

/** Every post of the threads as the server would store it, with the trips the measured server gives. */
export const entriesOf = async (threads: readonly SeedThread[], hmac: TripHMAC): Promise<readonly Entry[]> => {
  const trips = await tripsOf(hmac);
  const plain = (body: string): string => toPlainText(body.replace(/\{trip:(\w+)\}/g, (_, author: string) => trips.get(author) ?? ''));
  return threads.flatMap(({ key, board, title, posts }) =>
    posts.map(({ body }, index) => {
      const target = parseReplyRefs(body).find((no) => no <= index);
      const answered = target === undefined ? undefined : posts[target - 1];
      return {
        id: `${key}#${index + 1}`,
        board: BOARDS[board].title,
        title,
        text: plain(body),
        answered: answered === undefined ? undefined : Array.from(plain(answered.body)).slice(0, ANSWERED_CHARS).join(''),
      };
    }),
  );
};
