// The frame sheet of a video (issue #6) lives under its attachment's key: files/<id>/frames/0.jpg. The file sweep
// owns a frame only while its attachment object is live, so a sheet written after a purge is swept (specs/video-frames.qnt).

const FRAMES = '/frames/';

export const frameKey = (r2Key: string): string => `${r2Key}${FRAMES}0.jpg`;

export type KeyParent = { readonly kind: 'object' | 'frame'; readonly parent: string };

/** A frame key names its attachment key; any other key is its own. */
export const parentOf = (key: string): KeyParent => {
  const at = key.indexOf(FRAMES);
  if (at === -1 || at + FRAMES.length === key.length) return { kind: 'object', parent: key };
  return { kind: 'frame', parent: key.slice(0, at) };
};

/** An attachments row as the sweep reads it. */
export type OwnerRow = { readonly r2Key: string; readonly objectDeletedAt: number | null };

const ownsKey = (key: string, rows: ReadonlyMap<string, OwnerRow>): boolean => {
  const { kind, parent } = parentOf(key);
  const row = rows.get(parent);
  if (row === undefined) return false;
  return kind === 'object' || row.objectDeletedAt === null;
};

export const ownedKeys = (keys: readonly string[], rows: readonly OwnerRow[]): ReadonlySet<string> => {
  const byKey = new Map(rows.map((row) => [row.r2Key, row]));
  return new Set(keys.filter((key) => ownsKey(key, byKey)));
};
