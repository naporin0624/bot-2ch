import { createHash } from 'node:crypto';

// Embeddings kept in the repository, so that a measurement needs neither a model nor a key. One line per text: the hash
// of the model and the text, then the vector as 8-bit numbers in base64. Rounding moves a cosine by about 0.001.

type Vector = readonly number[];
export type VectorFile = ReadonlyMap<string, Vector>;

const MAX_LEVEL = 127;

/** 24 digits: 32 would look like a Cloudflare id to `pnpm check:deployment-values`. */
export const vectorKey = (model: string, text: string): string => createHash('sha256').update(`${model}\n${text}`).digest('hex').slice(0, 24);

/** Scaled so that the largest number is 127: cosine similarity does not depend on the length. */
export const roundVector = (vector: Vector): Vector => {
  const largest = Math.max(...vector.map(Math.abs));
  return largest === 0 ? vector : vector.map((value) => Math.round((value / largest) * MAX_LEVEL));
};

const encode = (vector: Vector): string => Buffer.from(Int8Array.from(vector).buffer).toString('base64');
const decode = (encoded: string): Vector => [...new Int8Array(Buffer.from(encoded, 'base64'))];

/** Sorted, so that adding a text changes one line. `vectors` are rounded ones. */
export const formatVectors = (vectors: VectorFile): string =>
  [...vectors]
    .map(([key, vector]) => `${key} ${encode(vector)}\n`)
    .toSorted()
    .join('');

export const parseVectors = (file: string): VectorFile =>
  new Map(
    file.split('\n').flatMap((line) => {
      const space = line.indexOf(' ');
      return space === -1 ? [] : [[line.slice(0, space), decode(line.slice(space + 1))] as const];
    }),
  );
