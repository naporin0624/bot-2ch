// A `Range` request header as /files answers it (RFC 9110 §14): one byte range is served as 206, a range past the
// end as 416, anything else (absent, malformed, several ranges, another unit) as the whole object.

export type ByteRange = { readonly kind: 'full' } | { readonly kind: 'partial'; readonly offset: number; readonly length: number } | { readonly kind: 'unsatisfiable' };

const FULL: ByteRange = { kind: 'full' };
const UNSATISFIABLE: ByteRange = { kind: 'unsatisfiable' };
const SINGLE_RANGE = /^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i;

const toPosition = (digits: string): number | undefined => {
  if (digits === '') return undefined;
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : undefined;
};

/** `bytes=-n`: the last n bytes. */
const suffixRange = (length: number, size: number): ByteRange => {
  if (length === 0 || size === 0) return UNSATISFIABLE;
  const served = Math.min(length, size);
  return { kind: 'partial', offset: size - served, length: served };
};

/** `bytes=a-` or `bytes=a-b`; a last position past the end is cut to it. */
const offsetRange = (first: number, last: number | undefined, size: number): ByteRange => {
  if ((last ?? first) < first) return FULL;
  if (first >= size) return UNSATISFIABLE;
  const end = last === undefined ? size - 1 : Math.min(last, size - 1);
  return { kind: 'partial', offset: first, length: end - first + 1 };
};

export const parseByteRange = (header: string | undefined, size: number): ByteRange => {
  if (header === undefined) return FULL;
  const match = SINGLE_RANGE.exec(header.trim());
  if (match === null) return FULL;
  const [, firstDigits = '', lastDigits = ''] = match;
  const first = toPosition(firstDigits);
  const last = toPosition(lastDigits);
  if (firstDigits === '' && last !== undefined) return suffixRange(last, size);
  if (first === undefined || (lastDigits !== '' && last === undefined)) return FULL;
  return offsetRange(first, last, size);
};
