import { z } from 'zod';
import type { Trip } from './model';

// `@◆trip` mentions. The trip is trip.ts `formatTrip`'s 10 base64url characters; an 11th one means it is not a trip.

/** Distinct trips one post records; a long body cannot fan out into thousands of rows in the numbering batch. */
export const MAX_MENTIONS_PER_POST = 16;

/** The 10 base64url characters after ◆. */
export const tripSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{10}$/, 'must be the 10 characters after ◆')
  .brand<'Trip'>();

/** `@◆trip` (or `＠◆trip`), the trip in group 1. A new global regex per call, so no lastIndex is shared. */
export const mentionPattern = (): RegExp => /[@＠]◆([A-Za-z0-9_-]{10})(?![A-Za-z0-9_-])/g;

/** Mentioned trips in order of first appearance, without the author's own, at most MAX_MENTIONS_PER_POST. */
export const parseMentions = (markdown: string, ownTrip: Trip | null): readonly Trip[] => {
  const trips = Array.from(markdown.matchAll(mentionPattern()), (match) => match[1] as Trip);
  return [...new Set(trips)].filter((trip) => trip !== ownTrip).slice(0, MAX_MENTIONS_PER_POST);
};
