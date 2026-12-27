import { createHash } from 'node:crypto';

// Embeddings kept in the repository, so that a measurement needs neither a model nor a key. One line per text: the hash
// of the model and the text, then the vector as 8-bit numbers in base64. Rounding moves a cosine by about 0.001.

type Vector = readonly number[];
export type VectorFile = ReadonlyMap<string, Vector>;

const MAX_LEVEL = 127;

export const vectorKey = (model: string, text: string): string => createHash('sha256').update(`${model}\n${text}`).digest('hex').slice(0, 32);

/** Scaled so that the largest number is 127: cosine similarity does not depend on the length. */
export const roundVector = (vector: Vector): Vector => {
  const largest = Math.max(...vector.map(Math.abs));
  return largest === 0 ? vector : vector.map((value) => Math.round((value / largest) * MAX_LEVEL));
};

const lineOf = ([key, vector]: readonly [string, Vector]): string => `${key} ${Buffer.from(Int8Array.from(vector).buffer).toString('base64')}\n`;

/** Sorted, so that adding a text changes one line. `vectors` are rounded ones. */
export const formatVectors = (vectors: VectorFile): string =>
  [...vectors]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(lineOf)
    .join('');

export const parseVectors = (file: string): VectorFile =>
  new Map(
    file.split('\n').flatMap((line) => {
      const [key = '', encoded] = line.split(' ');
      return encoded === undefined ? [] : [[key, [...new Int8Array(Buffer.from(encoded, 'base64'))]] as const];
    }),
  );
