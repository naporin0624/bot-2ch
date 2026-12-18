import type { EpochMillis } from '@bot-2ch/domain/model';

// Display formats shared by the views. Times use one fixed zone so SSR and the browser print the same text
// (no hydration mismatch); the <time> element carries the exact instant.

export const DISPLAY_TIME_ZONE = 'Asia/Tokyo';

const KIB = 1024;
const MIB = KIB * 1024;

/** `999 B`, `1.5 KB`, `2.0 MB`. */
export const formatBytes = (bytes: number): string => {
  if (bytes < KIB) return `${bytes} B`;
  if (bytes < MIB) return `${(bytes / KIB).toFixed(1)} KB`;
  return `${(bytes / MIB).toFixed(1)} MB`;
};

/** 1 to 8 characters after the last dot, with something before that dot (not `.bashrc`). */
const EXTENSION = /^.+\.([^.]{1,8})$/;

/** A short kind label for a file chip: the extension, else the mime subtype, else FILE. */
export const fileKindLabel = (filename: string, mime: string): string => {
  const extension = EXTENSION.exec(filename)?.[1];
  if (extension !== undefined) return extension.toUpperCase();
  const subtype = mime.split('/')[1] ?? '';
  return subtype === '' ? 'FILE' : subtype.toUpperCase();
};

const dateTime = new Intl.DateTimeFormat('ja-JP', {
  timeZone: DISPLAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const part = (parts: readonly Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? '';

/** 2ch style: `2026/12/18(金) 19:22:03`. */
export const formatPostedAt = (at: EpochMillis): string => {
  const parts = dateTime.formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => part(parts, type);
  return `${get('year')}/${get('month')}/${get('day')}(${get('weekday')}) ${get('hour')}:${get('minute')}:${get('second')}`;
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const yearOf = (at: EpochMillis): string => part(dateTime.formatToParts(at), 'year');

/** `12/19 04:01`, with the year (`2025/12/19 04:01`) when it is not the year of `now` in the display zone. */
const formatDayTime = (at: EpochMillis, now: EpochMillis): string => {
  const parts = dateTime.formatToParts(at);
  const get = (type: Intl.DateTimeFormatPartTypes) => part(parts, type);
  const day = `${get('month')}/${get('day')} ${get('hour')}:${get('minute')}`;
  return get('year') === yearOf(now) ? day : `${get('year')}/${day}`;
};

/** A board's latest post as of `now`: `just now`, `N min ago` under an hour (a future instant is just now), else the day and time. */
export const formatActivityTime = (at: EpochMillis, now: EpochMillis): string => {
  const elapsed = now - at;
  if (elapsed < MINUTE_MS) return 'just now';
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`;
  return formatDayTime(at, now);
};

/** The machine-readable instant for <time dateTime>. */
export const isoOf = (at: EpochMillis): string => new Date(at).toISOString();

/** `1 post`, `2 posts`, `0 posts`: the noun takes an `s` unless the count is one. */
export const countOf = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** `3–52`, or `200` for a range of one post. */
export const noRange = (from: number, to: number): string => (from === to ? String(from) : `${from}–${to}`);
