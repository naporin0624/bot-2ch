import { utf8ByteLength } from './limits';

export const MAX_FILENAME_BYTES = 255;
export const FALLBACK_FILENAME = 'file';
/** A longer suffix is not treated as an extension when cutting a long name. */
const MAX_KEPT_EXTENSION_BYTES = 16;
/** Dots and white space at the end of a name. */
const TRAILING_DOTS_AND_SPACES = /[.\s]+$/;

// C0 controls, DEL, C1 controls, zero-width characters and bidi controls (they can disguise the shown name).
// oxlint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** The suffix from the last dot, when the dot is neither the first nor the last character. */
const extensionWithDot = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1 ? name.slice(dot) : '';
};

/** Lowercased extension without the dot (`a.PNG` → `png`), or undefined. */
export const extensionOf = (name: string): string | undefined => {
  const extension = extensionWithDot(name);
  return extension === '' ? undefined : extension.slice(1).toLowerCase();
};

/** The longest prefix of whole code points that fits in `maxBytes` UTF-8 bytes. */
const takeBytes = (text: string, maxBytes: number): string => {
  const chars = Array.from(text);
  const fit = chars.reduce(
    (acc, char) => {
      const total = acc.total + utf8ByteLength(char);
      return acc.open && total <= maxBytes ? { total, count: acc.count + 1, open: true } : { ...acc, open: false };
    },
    { total: 0, count: 0, open: true },
  );
  return chars.slice(0, fit.count).join('');
};

/** Cuts the stem so that stem + kept extension fit in MAX_FILENAME_BYTES; a short name comes back whole. */
const truncate = (name: string): string => {
  const extension = extensionWithDot(name);
  const kept = utf8ByteLength(extension) > MAX_KEPT_EXTENSION_BYTES ? '' : extension;
  return takeBytes(name.slice(0, name.length - kept.length), MAX_FILENAME_BYTES - utf8ByteLength(kept)) + kept;
};

const lastSegment = (path: string): string => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);

/** Upload filename for storage and Content-Disposition: last path segment, no controls, no leading dots, NFC, ≤ 255 bytes. */
export const normalizeFilename = (raw: string): string => {
  const base = lastSegment(raw.normalize('NFC'));
  // Windows drops trailing dots and spaces, so `run.bat.` would save as `run.bat`.
  const cleaned = base.replace(CONTROL_CHARACTERS, '').trim().replace(/^\.+/, '').replace(TRAILING_DOTS_AND_SPACES, '').trim();
  // The cut can end on `.bat.` again, so the tail is stripped once more.
  return cleaned === '' ? FALLBACK_FILENAME : truncate(cleaned).replace(TRAILING_DOTS_AND_SPACES, '');
};
