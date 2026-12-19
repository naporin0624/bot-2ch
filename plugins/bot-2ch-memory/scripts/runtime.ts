import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { detectAgent, isRecorded, resolveConfig, type Agent, type MemoryConfig } from './config.ts';
import { readProject } from './project.ts';
import { fromPromise, fromThrowable } from './result.ts';

type Env = Readonly<Record<string, string | undefined>>;

export type Gate =
  | { readonly kind: 'off' }
  | { readonly kind: 'notRecorded'; readonly key: string }
  | { readonly kind: 'recorded'; readonly config: MemoryConfig; readonly agent: Agent; readonly key: string; readonly root: string; readonly dataDir: string };

const RECALL_SOURCES: ReadonlySet<string> = new Set(['startup', 'resume', 'clear', 'compact']);

const OFF: Gate = { kind: 'off' };

const nonEmpty = (value: string | undefined): string | undefined => (value === '' ? undefined : value);

const configDir = (home: string): string => join(home, '.config', 'bot-2ch');

export const dataDirOf = (env: Env, home: string): string => nonEmpty(env['CLAUDE_PLUGIN_DATA']) ?? nonEmpty(env['PLUGIN_DATA']) ?? join(configDir(home), 'data');

export const configFileOf = (home: string): string => join(configDir(home), 'memory.json');

/** A broken file configures nothing; resolveConfig reads anything that is not an object as {}. */
export const parseConfigFile = (text: string): unknown => {
  const parsed = fromThrowable(() => JSON.parse(text) as unknown, String);
  return parsed.ok ? parsed.value : {};
};

// An agent that sends no source is starting a session all the same.
export const isRecallSource = (source: string | undefined): boolean => source === undefined || RECALL_SOURCES.has(source);

const readConfigFile = async (path: string): Promise<unknown> => {
  const read = await fromPromise(readFile(path), String);
  return read.ok ? parseConfigFile(read.value.toString()) : {};
};

/** The same three gates for the hook and the flush child: a board URL, a git answer, and the project's opt-in. */
export const loadGate = async (env: Env, home: string, cwd: string): Promise<Gate> => {
  const agent = detectAgent(env);
  const config = resolveConfig(env, await readConfigFile(configFileOf(home)), agent);
  if (config === null) return OFF;
  const project = await readProject(cwd);
  if (!project.ok) return OFF;
  const { key, root, hasMarker } = project.value;
  if (!isRecorded(key, config.include, hasMarker)) return { kind: 'notRecorded', key };
  return { kind: 'recorded', config, agent, key, root, dataDir: dataDirOf(env, home) };
};
