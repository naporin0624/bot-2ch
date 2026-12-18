import type { MiddlewareHandler } from 'hono';
import { summarizeMcpRequest } from './mask-author';

/** Bodies above this are not parsed for the log line (they may be near the bodyLimit). */
const SUMMARY_MAX_BYTES = 262_144;

const parseJSON = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const shouldSummarize = (request: Request): boolean => {
  const length = Number(request.headers.get('content-length') ?? Number.NaN);
  return request.method === 'POST' && new URL(request.url).pathname === '/mcp' && length > 0 && length <= SUMMARY_MAX_BYTES;
};

const describeRequest = async (request: Request): Promise<string> => {
  const head = `${request.method} ${new URL(request.url).pathname}`;
  if (!shouldSummarize(request)) return head;
  const summary = summarizeMcpRequest(parseJSON(await request.clone().text()));
  return summary === '' ? head : `${head} ${summary}`;
};

/** Request log whose MCP line carries the tool and the masked author, never the body or the trip secret. */
export const requestLog =
  (print: (line: string) => void): MiddlewareHandler =>
  async (c, next) => {
    const started = Date.now();
    const line = await describeRequest(c.req.raw);
    await next();
    print(`${line} -> ${c.res.status} ${Date.now() - started}ms`);
  };
