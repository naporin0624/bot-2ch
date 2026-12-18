import type { RoomSignal } from '@bot-2ch/domain/room';
import { boardSlugSchema, threadIDSchema } from '@bot-2ch/domain/schemas';
import type { Thread, ThreadID } from '@bot-2ch/domain/model';
import { z } from 'zod';
import type { BoardBatch, BoardChange } from './board-batch';

// Frames the Room DO sends (design spec §2.3). Signals only: the thread room says "posted up to lastNo" or "post no was deleted",
// the board room carries the changed rows' metadata. Bodies are always pulled over HTTP.

export type BoardFrame = { readonly type: 'threads'; readonly upserted: readonly Thread[]; readonly deleted: readonly ThreadID[] };

/** The board itself was deleted: the page pulls the board again (the 404 is what it shows). */
export type BoardDeletedFrame = { readonly type: 'boardDeleted' };

/** Every frame the board room sends. */
export type BoardRoomFrame = BoardFrame | BoardDeletedFrame;

export type RoomMessage = RoomSignal | BoardRoomFrame;

export const encodeRoomSignal = (signal: RoomSignal): string => JSON.stringify(signal);

const toFrame = (frame: BoardFrame, change: BoardChange): BoardFrame => {
  switch (change.kind) {
    case 'upsert':
      return { ...frame, upserted: [...frame.upserted, change.thread] };
    case 'deleted':
      return { ...frame, deleted: [...frame.deleted, change.threadID] };
    default: {
      const _exhaustive: never = change;
      return _exhaustive;
    }
  }
};

export const encodeBoardBatch = (batch: BoardBatch): string => JSON.stringify(batch.reduce<BoardFrame>(toFrame, { type: 'threads', upserted: [], deleted: [] }));

export const encodeBoardDeleted = (): string => JSON.stringify({ type: 'boardDeleted' } satisfies BoardDeletedFrame);

const epochMillis = z.number().int().nonnegative();

const threadStateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('open') }),
  z.object({ kind: z.literal('full') }),
  z.object({ kind: z.literal('archived') }),
  z.object({ kind: z.literal('deleted'), deletedAt: epochMillis }),
]);

const threadSchema = z.object({
  id: threadIDSchema,
  board: boardSlugSchema,
  title: z.string(),
  createdAt: epochMillis,
  lastPostedAt: epochMillis,
  postCount: z.number().int().nonnegative(),
  state: threadStateSchema,
}) satisfies z.ZodType<Thread>;

const roomMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('posted'), lastNo: z.number().int().nonnegative() }),
  z.object({ type: z.literal('deleted'), no: z.number().int().positive() }),
  z.object({ type: z.literal('threads'), upserted: z.array(threadSchema), deleted: z.array(threadIDSchema) }),
  z.object({ type: z.literal('boardDeleted') }),
]);

const parseJSON = (data: string): unknown => {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
};

/** A frame from the room, or undefined for anything else (the auto-response "pong", binary, garbage). */
export const decodeRoomMessage = (data: unknown): RoomMessage | undefined => {
  if (typeof data !== 'string') return undefined;
  return roomMessageSchema.safeParse(parseJSON(data)).data;
};
