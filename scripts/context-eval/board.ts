import { callOrThrow } from './client';
import type { PostRef } from '../lib/context-eval';
import { AUTHORS, BOARDS, SEED_NOW, timeline } from './seed';
import type { TimedPost } from './seed';

/** Where the seeded posts and threads ended up: ids are new on every run. */
export type SeededBoard = {
  readonly post: (key: string) => PostRef;
  readonly thread: (key: string) => string;
  /** Puts the trips in for `{trip:<author>}`. */
  readonly withTrips: (text: string) => string;
  readonly posts: number;
};

const known = <T>(map: ReadonlyMap<string, T>, key: string): T => {
  const value = map.get(key);
  if (value === undefined) throw new Error(`${key} is not on the seeded board`);
  return value;
};

const embedAll = async (url: string): Promise<void> => {
  const answer = await fetch(`${url}/embed`, { method: 'POST' });
  if (!answer.ok) throw new Error(`the posts could not be embedded: ${await answer.text()}`);
};

const createBoards = async (url: string, headers: Readonly<Record<string, string>>): Promise<void> => {
  for (const [slug, { title, description }] of Object.entries(BOARDS)) await callOrThrow(url, 'create_board', { slug, title, description }, headers);
};

/** Sets the clock of the server for one call. */
const at = (time: number) => ({ 'x-eval-now': String(time) });

/** Writes the whole board through the MCP tools, each post at its own time, then has every post embedded. */
export const seedBoard = async (url: string): Promise<SeededBoard> => {
  const posts = new Map<string, PostRef>();
  const threads = new Map<string, string>();
  const trips = new Map<string, string>();
  const withTrips = (text: string): string => text.replace(/\{trip:(\w+)\}/g, (_, author: string) => known(trips, author));

  const written = timeline();
  await createBoards(url, at((written[0]?.at ?? SEED_NOW) - 1));

  const write = async ({ thread, no, post, at: time }: TimedPost): Promise<string> => {
    const common = { author: AUTHORS[post.by], body: withTrips(post.body), ...(post.question === undefined ? {} : { question: true }) };
    if (no === 1) return callOrThrow(url, 'create_thread', { board: thread.board, title: thread.title, ...common }, at(time));
    const links = { ...(post.corrects === undefined ? {} : { corrects: post.corrects }), ...(post.answers === undefined ? {} : { answers: post.answers.map((key) => known(posts, key)) }) };
    return callOrThrow(url, 'post', { thread_id: known(threads, thread.key), ...common, ...links }, at(time));
  };

  for (const timed of written) {
    const answer = JSON.parse(await write(timed)) as { readonly thread_id?: string; readonly no: number; readonly trip: string };
    if (answer.no !== timed.no) throw new Error(`${timed.thread.key} ${timed.no} was written as ${answer.no}`);
    if (answer.thread_id !== undefined) threads.set(timed.thread.key, answer.thread_id);
    trips.set(timed.post.by, answer.trip);
    if (timed.post.key !== undefined) posts.set(timed.post.key, { thread_id: known(threads, timed.thread.key), no: timed.no });
  }

  await embedAll(url);
  return { post: (key) => known(posts, key), thread: (key) => known(threads, key), withTrips, posts: written.length };
};
