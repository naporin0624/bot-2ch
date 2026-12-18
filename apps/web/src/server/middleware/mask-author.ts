// The trip secret after `#` must never reach a log (design spec §8.3).

export const maskAuthor = (author: string): string => {
  const hash = author.indexOf('#');
  return hash === -1 ? author : `${author.slice(0, hash)}#***`;
};

const isRecord = (value: unknown): value is { readonly [key: string]: unknown } => typeof value === 'object' && value !== null && !Array.isArray(value);

const summarizeMessage = (message: unknown): string => {
  if (!isRecord(message) || typeof message['method'] !== 'string') return '';
  const params = isRecord(message['params']) ? message['params'] : {};
  const args = isRecord(params['arguments']) ? params['arguments'] : {};
  const tool = typeof params['name'] === 'string' ? params['name'] : undefined;
  const author = typeof args['author'] === 'string' ? `author=${maskAuthor(args['author'])}` : undefined;
  return [message['method'], tool, author].filter((part) => part !== undefined).join(' ');
};

/** One log line for a JSON-RPC body: method, tool name and the masked author only (never the body). */
export const summarizeMcpRequest = (body: unknown): string => (Array.isArray(body) ? body.map(summarizeMessage).join('; ') : summarizeMessage(body));
