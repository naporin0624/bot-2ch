import { StorageUnavailableError } from '@bot-2ch/domain/errors';
import { errAsync, okAsync } from 'neverthrow';
import type { DB } from './d1';
import { fromStorage } from './d1';
import type { BodyStore } from './ports';

const PREFIX = 'bodies/';
/** The sweep_marks row of the Cron's walk over bodies/. */
const BODY_MARK = 'bodies';

/** Long post bodies in R2 (BODIES), and which of them D1 posts still reference. */
export const createBodyStore = (bucket: R2Bucket, db: DB): BodyStore => ({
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
  readMark: () => fromStorage(db.$client.prepare('SELECT last_key FROM sweep_marks WHERE name = ?').bind(BODY_MARK).first<{ last_key: string }>()).map((row) => row?.last_key ?? undefined),
  writeMark: (lastKey) =>
    fromStorage(
      lastKey === undefined
        ? db.$client.prepare('DELETE FROM sweep_marks WHERE name = ?').bind(BODY_MARK).run()
        : db.$client.prepare('INSERT INTO sweep_marks (name, last_key) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET last_key = ?2').bind(BODY_MARK, lastKey).run(),
    ).map(() => undefined),
});
