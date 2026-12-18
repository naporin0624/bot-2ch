import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { BodyStore } from './ports';
import { createSweepMark } from './sweep-marks';

const PREFIX = 'bodies/';
/** The sweep_marks row of the Cron's walk over bodies/. */
const BODY_MARK = 'bodies';

/** Long post bodies in R2 (BODIES), and which of them D1 posts still reference. */
export const createBodyStore = (bucket: R2Bucket, db: DB): BodyStore => {
  const mark = createSweepMark(db, BODY_MARK);
  return {
    put: (key, text) => fromStorage(bucket.put(key, text, { httpMetadata: { contentType: 'text/markdown; charset=utf-8' } })).map(() => undefined),
    get: (key) =>
      fromStorage(bucket.get(key)).andThen((object) => (object === null ? errAsync(new StorageUnavailableError({ cause: new Error(`body object ${key} is missing`) })) : fromStorage(object.text()))),
    delete: (key) => fromStorage(bucket.delete(key)),
    list: (startAfter, limit) =>
      fromStorage(bucket.list({ prefix: PREFIX, limit, ...(startAfter === undefined ? {} : { startAfter }) })).map((listed) => ({
        objects: listed.objects.map((object) => ({ key: object.key, uploadedAt: object.uploaded.getTime() })),
        more: listed.truncated,
      })),
    referenced: (keys) => {
      if (keys.length === 0) return okAsync(new Set<string>());
      return fromStorage(db.$client.prepare('SELECT body_r2_key FROM posts WHERE body_r2_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(keys)).all<{ body_r2_key: string }>()).map(
        ({ results }) => new Set(results.map((row) => row.body_r2_key)),
      );
    },
    readMark: () => mark.read(),
    writeMark: (lastKey) => mark.write(lastKey),
  };
};
