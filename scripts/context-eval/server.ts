import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LOCAL_D1_ID } from '../../apps/web/src/config/deployment';
import { environmentOf, stopOnExit } from './children';

// Runs the Worker of apps/web/test/context-eval on an empty local D1, on this machine only.

const ROOT = join(import.meta.dirname, '../..');
const WEB = join(ROOT, 'apps/web');
const PASSED_ON = ['PATH', 'HOME', 'TMPDIR', 'LANG'];
const START_TRIES = 240;

export type ContextServer = { readonly url: string; readonly stop: () => void };

const freePort = (): number => {
  const script = "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })";
  return Number(spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' }).stdout);
};

const isUp = async (url: string): Promise<boolean> => {
  try {
    const { ok } = await fetch(`${url}/api/viewer`);
    return ok;
  } catch {
    return false;
  }
};

const comesUp = async (url: string, server: ChildProcess): Promise<boolean> => {
  for (const _ of Array.from({ length: START_TRIES })) {
    if (server.exitCode !== null) return false;
    if (await isUp(url)) return true;
    await sleep(500);
  }
  return false;
};

const migrate = (state: string): void => {
  mkdirSync(state, { recursive: true });
  const args = ['exec', 'cf', 'd1', 'migrations', 'apply', LOCAL_D1_ID, '--local', '--persist-to', state, '--dir', 'src/db/migrations'];
  const { status, stdout, stderr } = spawnSync('pnpm', args, { cwd: WEB, encoding: 'utf8' });
  if (status !== 0) throw new Error(`the migrations failed: ${stdout}${stderr}`);
};

export const startContextServer = async (modelURL: string, now: number): Promise<ContextServer> => {
  const state = join(WEB, '.cloudflare', `context-eval-${process.pid}`);
  const log = `${state}.log`;
  const clean = (): void => {
    rmSync(state, { recursive: true, force: true });
    rmSync(log, { force: true });
  };
  stopOnExit(clean);
  migrate(state);
  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const output = openSync(log, 'w');
  const child = spawn(
    process.execPath,
    [join(WEB, 'node_modules/vite/bin/vite.js'), 'dev', '--config', join(WEB, 'test/context-eval/vite.config.ts'), '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    { cwd: WEB, env: { ...environmentOf(PASSED_ON), CONTEXT_EVAL_MODEL_URL: modelURL, CONTEXT_EVAL_NOW: String(now), CONTEXT_EVAL_STATE_DIR: state }, stdio: ['ignore', output, output] },
  );
  const stop = (): void => {
    child.kill();
    clean();
  };
  stopOnExit(stop);

  if (await comesUp(url, child)) return { url, stop };
  const said = readFileSync(log, 'utf8').slice(-2000);
  stop();
  throw new Error(`the measured server did not start: ${said}`);
};
