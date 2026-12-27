import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startContextModel } from './model';
import type { ContextModel, Embed } from './model';
import { startContextServer } from './server';
import { EVAL_MODEL } from '../lib/semantic-eval';
import { formatVectors, parseVectors } from '../lib/vector-file';
import { seedBoard } from './board';
import type { SeededBoard } from './board';
import { SEED_NOW } from './seed';

const VECTORS = join(import.meta.dirname, 'vectors.txt');

export type MeasuredBoard = { readonly url: string; readonly board: SeededBoard; readonly model: ContextModel };

export const saveVectors = (model: ContextModel): void => writeFileSync(VECTORS, formatVectors(model.vectors()));

/** The commit the numbers belong to; `+` when the checkout has changes. */
export const measuredCommit = (): string => {
  const git = (...args: readonly string[]): string => spawnSync('git', [...args], { cwd: import.meta.dirname, encoding: 'utf8' }).stdout.trim();
  return `${git('rev-parse', '--short=8', 'HEAD')}${git('status', '--porcelain') === '' ? '' : '+'}`;
};

/** Starts the server on an empty board, seeds it, and stops everything after `measure`. */
export const withMeasuredBoard = async <T>(embed: Embed | undefined, measure: (measured: MeasuredBoard) => Promise<T>): Promise<T> => {
  const model = await startContextModel(EVAL_MODEL, existsSync(VECTORS) ? parseVectors(readFileSync(VECTORS, 'utf8')) : new Map(), embed);
  try {
    const server = await startContextServer(model.url, SEED_NOW);
    try {
      const board = await seedBoard(server.url);
      if (model.missing().length > 0 || model.indexed() < board.posts)
        throw new Error(`${model.missing().length} texts have no vector and ${model.indexed()} vectors stand for ${board.posts} posts: run \`pnpm context:eval --embed\` (docs/development.md)`);
      return await measure({ url: server.url, board, model });
    } finally {
      server.stop();
    }
  } finally {
    await model.close();
  }
};
