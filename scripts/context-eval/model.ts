import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { roundVector, vectorKey } from '../lib/vector-file';
import type { VectorFile } from '../lib/vector-file';
import { createVectorStore } from '../lib/vector-store';
import type { StoredVector, VectorQuery } from '../lib/vector-store';

// The model and the index of the measured board, on this machine: vectors come from a file, and from `embed` for the
// texts that are not in it.

export type Embed = (texts: readonly string[]) => Promise<readonly (readonly number[])[]>;

export type ContextModel = {
  readonly url: string;
  /** What the file held, and what `embed` added. */
  readonly vectors: () => VectorFile;
  /** Texts that had no vector and no way to get one. */
  readonly missing: () => readonly string[];
  readonly indexed: () => number;
  readonly close: () => Promise<void>;
};

export const bodyOf = async (request: IncomingMessage): Promise<unknown> => json(request);

export const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

export const close = async (server: Server): Promise<void> => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
};

export const startContextModel = async (modelName: string, file: VectorFile, embed?: Embed): Promise<ContextModel> => {
  const vectors = new Map(file);
  const missing = new Set<string>();
  const store = createVectorStore();

  const embedTexts = async (texts: readonly string[]) => {
    const unknown = [...new Set(texts)].filter((text) => !vectors.has(vectorKey(modelName, text)));
    if (unknown.length > 0 && embed === undefined) {
      for (const text of unknown) missing.add(text);
      throw new Error(`${unknown.length} texts have no vector in the file`);
    }
    if (embed !== undefined && unknown.length > 0) for (const [index, vector] of (await embed(unknown)).entries()) vectors.set(vectorKey(modelName, unknown[index] ?? ''), roundVector(vector));
    return { data: texts.map((text) => vectors.get(vectorKey(modelName, text))) };
  };

  const answer = async (path: string, body: unknown): Promise<unknown> => {
    switch (path) {
      case '/embed':
        return embedTexts(body as readonly string[]);
      case '/upsert':
        return store.upsert(body as readonly StoredVector[]);
      case '/remove':
        return store.remove(body as readonly string[]);
      case '/query':
        return { matches: store.query(body as VectorQuery) };
      default:
        throw new Error(`no ${path} here`);
    }
  };

  const respond = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const result = await answer(request.url ?? '', await bodyOf(request));
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result ?? null));
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  };

  const server = createServer((request, response) => void respond(request, response));
  const url = await listen(server);
  return { url, vectors: () => vectors, missing: () => [...missing], indexed: store.size, close: async () => close(server) };
};
