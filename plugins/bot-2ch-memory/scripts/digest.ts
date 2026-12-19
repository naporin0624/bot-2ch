import { redact } from './redact.ts';

import type { Agent } from './config.ts';
import { tildeHome, type SpoolEvent } from './events.ts';

export type DigestMeta = {
  readonly sessionID: string;
  readonly agent: Agent;
  readonly model: string | null;
  readonly home: string;
};

const MAX_PATHS = 20;
const MAX_COMMANDS = 10;
const RESULT_LIMIT = 1500;
const SHORT_LAST = 200;
const SESSION_PREFIX = 8;

const unique = (values: readonly string[]): readonly string[] => [...new Set(values)];

const lastText = (events: readonly SpoolEvent[]): string | null => events.reduce<string | null>((acc, event) => (event.kind === 'last' ? event.text : acc), null);

export const isEmptyTurn = (events: readonly SpoolEvent[]): boolean => {
  const hasWork = events.some((e) => e.kind === 'prompt' || e.kind === 'edit' || e.kind === 'command');
  return !hasWork && (lastText(events)?.length ?? 0) < SHORT_LAST;
};

const codeSpan = (text: string): string => {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  if (longestRun === 0) return `\`${text}\``;
  const fence = '`'.repeat(longestRun + 1);
  return `${fence} ${text} ${fence}`;
};

const codeList = (items: readonly string[], max: number): string => {
  const shown = items.slice(0, max).map(codeSpan).join(' ');
  const rest = items.length - max;
  return rest > 0 ? `${shown} …（+${rest}）` : shown;
};

const collapse = (text: string): string => text.replace(/\s*\n\s*/g, ' ');

const requestSection = (prompts: readonly string[]): string | null => {
  const [only, ...others] = prompts;
  if (only === undefined) return null;
  if (others.length === 0) return `**依頼**: ${only}`;
  return `**依頼**:\n${prompts.map((p) => `- ${collapse(p)}`).join('\n')}`;
};

const listSection = (heading: string, items: readonly string[], max: number): string | null => (items.length === 0 ? null : `**${heading}**: ${codeList(items, max)}`);

const pick = <K extends SpoolEvent['kind']>(events: readonly SpoolEvent[], kind: K): readonly Extract<SpoolEvent, { kind: K }>[] =>
  events.filter((e): e is Extract<SpoolEvent, { kind: K }> => e.kind === kind);

const footer = (meta: DigestMeta): string => `<sub>session ${meta.sessionID.slice(0, SESSION_PREFIX)} · ${meta.agent} · ${meta.model ?? 'unknown'}</sub>`;

export const renderDigest = (events: readonly SpoolEvent[], meta: DigestMeta): string | null => {
  if (isEmptyTurn(events)) return null;
  const last = lastText(events);
  const sections = [
    requestSection(pick(events, 'prompt').map((e) => e.text)),
    listSection('変更', unique(pick(events, 'edit').map((e) => e.path)), MAX_PATHS),
    listSection('実行', unique(pick(events, 'command').map((e) => e.command)), MAX_COMMANDS),
    last === null || last === '' ? null : `**結果**: ${last.slice(0, RESULT_LIMIT)}`,
    footer(meta),
  ].filter((s): s is string => s !== null);
  return tildeHome(redact(sections.join('\n\n')), meta.home);
};
