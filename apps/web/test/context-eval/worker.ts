import type { VectorStore } from '../../src/server/repositories/semantic-index';
import { okAsync } from 'neverthrow';
import { createApp } from '../../src/server/app';
import { makeWriteServices } from '../../src/server/write-services';

// The real app and its real services, with what a measurement has to hold still: the clock, the rate limits, and the
// embeddings, which come from the script that runs it (scripts/context-eval/model.ts).

type EvalEnv = Env & { readonly MODEL_URL: string; readonly NOW: string };

const realtime = { notify: () => okAsync(undefined), connect: () => okAsync(new Response(null)) };
const unlimited = { limit: async () => ({ success: true }) };

const ask = async (url: string, body: unknown): Promise<unknown> => {
  const answer = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
  if (!answer.ok) throw new Error(await answer.text());
  return answer.json();
};

const model = (url: string) => ({ run: async (_name: string, { text }: { readonly text: readonly string[] }) => ask(`${url}/embed`, text) });
const store = (url: string): VectorStore => ({
  upsert: async (vectors) => ask(`${url}/upsert`, vectors),
  deleteByIds: async (ids) => ask(`${url}/remove`, ids),
  query: async (vector, { topK, filter }) => ask(`${url}/query`, { vector, topK, filter }) as ReturnType<VectorStore['query']>,
});

/** Seeding leaves the vectors to `/embed`, which takes them in batches. */
const bindingsOf = (env: EvalEnv, seeding: boolean): Env =>
  ({
    ...env,
    RATE_LIMITER: unlimited,
    READ_RATE_LIMITER: unlimited,
    SEARCH_RATE_LIMITER: unlimited,
    ...(seeding ? {} : { AI: model(env.MODEL_URL), VECTORIZE: store(env.MODEL_URL) }),
  }) as unknown as Env;

const makeServices = (env: Env, ctx: ExecutionContext) => ({ ...makeWriteServices(env, ctx, realtime), realtime });

const app = createApp(makeServices, { verifyAccessToken: () => okAsync({}), print: () => undefined, renderPage: () => new Response('not measured', { status: 404 }) });

const embedAll = async (env: Env, ctx: ExecutionContext): Promise<Response> =>
  makeServices(env, ctx)
    .embedding.embedPending(Date.now())
    .match(
      () => new Response(null, { status: 204 }),
      (error) => new Response(error.message, { status: 500 }),
    );

export default {
  fetch: async (request, env, ctx) => {
    const writtenAt = request.headers.get('x-eval-now');
    const now = Number(writtenAt ?? env.NOW);
    // Every time in the answers comes from here, so two runs give the same ones.
    Date.now = () => now;
    const bindings = bindingsOf(env, writtenAt !== null);
    return new URL(request.url).pathname === '/embed' ? embedAll(bindings, ctx) : app.fetch(request, bindings, ctx);
  },
} satisfies ExportedHandler<EvalEnv>;
