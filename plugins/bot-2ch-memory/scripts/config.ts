import { basename } from 'node:path';

export type Agent = 'claude-code' | 'codex';

export type MemoryConfig = {
  readonly url: string;
  readonly clientID: string | null;
  readonly clientSecret: string | null;
  readonly board: string;
  readonly name: string;
  readonly summarizer: 'none' | 'claude' | 'codex';
  readonly include: readonly string[];
  readonly secret: string | null;
};

type Env = Readonly<Record<string, string | undefined>>;
type FileValues = Readonly<Record<string, unknown>>;

const SUMMARIZERS = ['none', 'claude', 'codex'] as const;

const nonEmpty = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const asRecord = (file: unknown): FileValues => (typeof file === 'object' && file !== null && !Array.isArray(file) ? Object.fromEntries(Object.entries(file)) : {});

const pick = (env: Env, file: FileValues, optionKey: string, envKey: string, fileKey: string): unknown =>
  nonEmpty(env[`CLAUDE_PLUGIN_OPTION_${optionKey}`]) ?? nonEmpty(env[envKey]) ?? nonEmpty(file[fileKey]);

const pickString = (env: Env, file: FileValues, optionKey: string, envKey: string, fileKey: string): string | null => nonEmpty(pick(env, file, optionKey, envKey, fileKey));

const splitInclude = (value: unknown): readonly string[] => {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return items.flatMap((item) => (typeof item === 'string' && item.trim() !== '' ? [item.trim()] : []));
};

const toSummarizer = (value: unknown): MemoryConfig['summarizer'] => SUMMARIZERS.find((candidate) => candidate === value) ?? 'none';

export const resolveConfig = (env: Env, file: unknown, agent: Agent): MemoryConfig | null => {
  if (env['BOT2CH_MEMORY_DISABLED'] === '1') return null;
  const values = asRecord(file);
  const url = pickString(env, values, 'URL', 'BOT2CH_URL', 'url');
  if (url === null) return null;
  return {
    url: url.replace(/\/+$/, ''),
    clientID: pickString(env, values, 'CLIENT_ID', 'BOT2CH_CLIENT_ID', 'clientID'),
    clientSecret: pickString(env, values, 'CLIENT_SECRET', 'BOT2CH_CLIENT_SECRET', 'clientSecret'),
    board: pickString(env, values, 'BOARD', 'BOT2CH_MEMORY_BOARD', 'board') ?? 'agent-memory',
    name: pickString(env, values, 'NAME', 'BOT2CH_MEMORY_NAME', 'name') ?? agent,
    summarizer: toSummarizer(pick(env, values, 'SUMMARIZER', 'BOT2CH_MEMORY_SUMMARIZER', 'summarizer')),
    include: splitInclude(nonEmpty(env['CLAUDE_PLUGIN_OPTION_INCLUDE']) ?? nonEmpty(env['BOT2CH_MEMORY_INCLUDE']) ?? values['include']),
    secret: pickString(env, values, 'SECRET', 'BOT2CH_MEMORY_SECRET', 'secret'),
  };
};

// Codex sets PLUGIN_ROOT next to CLAUDE_PLUGIN_ROOT; Claude Code sets only the latter.
export const detectAgent = (env: Env): Agent => (nonEmpty(env['PLUGIN_ROOT']) !== null ? 'codex' : 'claude-code');

const REMOTE_PATTERNS = [/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?(?<host>[^/:]+)(?::\d+)?\/(?<path>.+)$/i, /^(?:[^@/:]+@)?(?<host>[^/:]+):(?<path>[^/].*)$/];

const parseRemote = (remoteURL: string): string | null => {
  const groups = REMOTE_PATTERNS.map((pattern) => pattern.exec(remoteURL.trim())?.groups).find((found) => found !== undefined);
  const path = (groups?.['path'] ?? '').replace(/\/+$/, '').replace(/\.git$/, '');
  return groups?.['host'] !== undefined && path !== '' ? `${groups['host'].toLowerCase()}/${path}` : null;
};

export const projectKey = (remoteURL: string | null, rootDir: string): string => (remoteURL === null ? null : parseRemote(remoteURL)) ?? basename(rootDir);

const escapeRegExp = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

const globToRegExp = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split('**')
      .map((part) => part.split('*').map(escapeRegExp).join('[^/]*'))
      .join('.*')}$`,
  );

export const isRecorded = (key: string, include: readonly string[], hasMarker: boolean): boolean => hasMarker || include.some((glob) => globToRegExp(glob).test(key));
