// Lets real agents answer the tasks of scripts/context-eval/tasks.ts from a seeded local board, by hand only: it spends
// the quota of the clients' own accounts (docs/development.md, "Measuring what a bot reads").
//   pnpm context:agents [--client claude|codex] [--task <id>] [--profile <name>] [--model <model>] [--log <file>]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { environmentOf, stopOnExit } from './context-eval/children';
import { measuredCommit, withMeasuredBoard } from './context-eval/measured-board';
import type { MeasuredBoard } from './context-eval/measured-board';
import { AGENT_TASKS } from './context-eval/tasks';
import type { AgentTask } from './context-eval/tasks';
import { CLIENT_NAMES, CLIENTS, isClientName, PERSONAL_FILES } from './lib/agent-clients';
import type { AgentRun, ClientName } from './lib/agent-clients';
import { rpc } from './context-eval/client';
import { answerLine, isProfileName, isRight, markdownTable, mean, PROFILES, samePost } from './lib/context-eval';
import { startRecorder } from './context-eval/recorder';
import type { RecordedCall, Recorder } from './context-eval/recorder';
import { embedWithCF } from './context-eval/workers-ai';

const TIMEOUT_MS = 300_000;
const PREAMBLE =
  'つないである掲示板（board のツール）を読んで、次の質問に答えてください。書き込みはできません。いまは 2026-12-01 09:00（日本時間）です。最後の行は「答え: 」で始め、答えをその 1 行に書いてください。';
/** All the environment an agent gets: neither the caller's tokens nor what marks a session inside another one. */
const PASSED_ON = ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG'];

const { values } = parseArgs({
  options: { client: { type: 'string' }, task: { type: 'string' }, profile: { type: 'string', default: 'defaults' }, model: { type: 'string' }, log: { type: 'string' } },
});
const { client, task, profile, model, log } = values;
const commit = measuredCommit();
const { BOT2CH_CF_PROFILE: cfProfile = '' } = process.env;

type Row = AgentRun & { readonly client: ClientName; readonly task: AgentTask; readonly calls: readonly RecordedCall[]; readonly reached: boolean; readonly right: boolean };

const runClient = async (name: ClientName, boardURL: string, prompt: string): Promise<AgentRun> => {
  const cwd = mkdtempSync(join(tmpdir(), 'bot2ch-agent-'));
  const child = spawn(name, [...CLIENTS[name].args(boardURL, prompt, model)], { cwd, env: environmentOf(PASSED_ON), stdio: ['ignore', 'pipe', 'inherit'], timeout: TIMEOUT_MS });
  const stop = (): void => {
    child.kill();
    rmSync(cwd, { recursive: true, force: true });
  };
  const keep = stopOnExit(stop);
  try {
    const output = text(child.stdout);
    await once(child, 'close');
    return CLIENTS[name].read(await output);
  } finally {
    keep();
    stop();
  }
};

const answerTask = async (name: ClientName, asked: AgentTask, { board }: MeasuredBoard, recorder: Recorder): Promise<Row> => {
  recorder.take();
  const run = await runClient(name, recorder.url, `${PREAMBLE}\n\n${board.withTrips(asked.prompt)}`);
  const { listed, calls } = recorder.take();
  if ((run.ended && !listed) || run.foreign.length > 0) throw new Error(`${name} did not run on this board alone: listed ${String(listed)}, other tools ${run.foreign.join(', ')}`);
  const shown = calls.flatMap(({ posts }) => posts);
  const reached = asked.posts.map(board.post).every((post) => shown.some((other) => samePost(other, post)));
  return { ...run, client: name, task: asked, calls, reached, right: run.ended && isRight(run.message, asked) };
};

const note = (row: Row): void => {
  console.error(`${row.client} ${row.task.id}: ${row.calls.length} calls, reached ${String(row.reached)}, right ${String(row.right)}${row.ended ? '' : ', DID NOT END'}`);
  if (log !== undefined) appendFileSync(log, `${JSON.stringify({ ...row, task: row.task.id, answer: answerLine(row.message) })}\n`);
};

const sum = (values_: readonly number[]): number => values_.reduce((total, value) => total + value, 0);
const count = (value: number): string => (Number.isNaN(value) ? '–' : Math.round(value).toLocaleString('en-US'));
const yes = (value: boolean): string => (value ? 'yes' : '**no**');
const charsOf = ({ calls }: Row): number => sum(calls.map(({ chars }) => chars));

const report = (rows: readonly Row[]): string => {
  const names = CLIENT_NAMES.filter((name) => rows.some((row) => row.client === name));
  const totals = names.map((name) => {
    const all = rows.filter((row) => row.client === name);
    const of = all.filter(({ ended }) => ended);
    const calls = of.flatMap((row) => row.calls);
    return [
      `${name} (${all[0]?.model ?? model ?? 'its default model'})`,
      `${of.filter(({ right }) => right).length} / ${of.length}`,
      `${of.filter(({ reached }) => reached).length} / ${of.length}`,
      of.length === 0 ? '–' : mean(of.map((row) => row.calls.length)).toFixed(1),
      count(mean(of.map(charsOf))),
      count(mean(of.map(({ inputTokens }) => inputTokens))),
      all.length - of.length,
      calls.filter(({ refused }) => refused).length,
      calls.filter(({ fallback }) => fallback).length,
    ];
  });
  const tasks = rows.map((row) => [
    row.client,
    row.task.id,
    row.ended ? yes(row.right) : 'did not end',
    yes(row.reached),
    row.calls.length,
    count(charsOf(row)),
    count(row.inputTokens),
    row.calls.map(({ tool }) => tool).join(', '),
  ]);
  return [
    markdownTable(
      ['client', 'right', 'expected posts reached', 'calls per task', 'characters per task', 'input tokens per task (client)', 'runs that did not end', 'refused calls', 'searches that fell back'],
      totals,
    ),
    markdownTable(['client', 'task', 'right', 'reached', 'calls', 'characters', 'input tokens', 'tools'], tasks),
  ].join('\n\n');
};

const main = async (): Promise<number> => {
  const tasks = AGENT_TASKS.filter(({ id }) => task === undefined || id === task);
  if (!isProfileName(profile) || (client !== undefined && !isClientName(client)) || tasks.length === 0) {
    console.error(`--client is one of ${CLIENT_NAMES.join(', ')}; --profile one of ${Object.keys(PROFILES).join(', ')}; --task one of ${AGENT_TASKS.map(({ id }) => id).join(', ')}`);
    return 2;
  }
  if (cfProfile === '') console.error('BOT2CH_CF_PROFILE is not set: a search in words of the agent has no vector and falls back to keyword');
  const names = client === undefined ? CLIENT_NAMES : [client];
  const personal = names.flatMap((name) => PERSONAL_FILES[name]).filter((file) => existsSync(join(homedir(), file)));
  if (personal.length > 0) {
    console.error(`The agents would read your own instructions: move ${personal.map((file) => `~/${file}`).join(' and ')} away first`);
    return 2;
  }
  const rows = await withMeasuredBoard(cfProfile === '' ? undefined : embedWithCF(cfProfile), async (measured) => {
    const { tools } = (await rpc(measured.url, 'tools/list', {})) as { readonly tools: Parameters<typeof startRecorder>[1] };
    const recorder = await startRecorder(measured.url, tools, PROFILES[profile]);
    let done: readonly Row[] = [];
    try {
      for (const name of names)
        for (const asked of tasks) {
          const row = await answerTask(name, asked, measured, recorder);
          note(row);
          done = [...done, row];
        }
    } finally {
      await recorder.close();
    }
    return done;
  });
  process.stdout.write(`Commit \`${commit}\`, profile \`${profile}\`\n\n${report(rows)}\n`);
  return 0;
};

process.exitCode = await main();
