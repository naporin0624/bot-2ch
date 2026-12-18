import { err, ok } from 'neverthrow';
import type { Result } from 'neverthrow';
import { AttachmentDeniedError, AttachmentTooLargeError } from './errors';
import { extensionOf, normalizeFilename } from './filename';

// The kind comes from magic bytes, never from the declared type or name (design spec §5).
// SVG is a file: it can carry script.

export const DEFAULT_DENYLIST: readonly string[] = ['exe', 'dll', 'msi', 'bat', 'cmd', 'com', 'scr', 'ps1', 'sh', 'jar', 'apk', 'dmg', 'app'];

export type ImageMIME = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export type DetectedKind = { readonly kind: 'image'; readonly mime: ImageMIME } | { readonly kind: 'file'; readonly mime: string };

export type KindLimits = {
  readonly maxImageBytes: number;
  readonly maxAttachmentBytes: number;
  /** Lowercase extensions without the dot. */
  readonly denylist: readonly string[];
};

export type DetectInput = {
  /** The first bytes of the content (at least 16 for every signature here). */
  readonly head: Uint8Array;
  /** Size of the whole content. */
  readonly bytes: number;
  readonly filename: string;
};

type Signature = { readonly offset: number; readonly bytes: readonly number[] };

const ascii = (text: string): readonly number[] => Array.from(text, (char) => char.charCodeAt(0));
const at = (offset: number, bytes: readonly number[]): Signature => ({ offset, bytes });

const matches = (head: Uint8Array, signatures: readonly Signature[]): boolean => signatures.every((signature) => signature.bytes.every((byte, index) => head[signature.offset + index] === byte));

const IMAGE_SIGNATURES: readonly { readonly mime: ImageMIME; readonly signatures: readonly Signature[] }[] = [
  { mime: 'image/png', signatures: [at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])] },
  { mime: 'image/jpeg', signatures: [at(0, [0xff, 0xd8, 0xff])] },
  { mime: 'image/gif', signatures: [at(0, ascii('GIF87a'))] },
  { mime: 'image/gif', signatures: [at(0, ascii('GIF89a'))] },
  { mime: 'image/webp', signatures: [at(0, ascii('RIFF')), at(8, ascii('WEBP'))] },
];

const EXECUTABLE_SIGNATURES: readonly (readonly Signature[])[] = [
  [at(0, ascii('MZ'))],
  [at(0, [0x7f, ...ascii('ELF')])],
  [at(0, [0xfe, 0xed, 0xfa, 0xce])],
  [at(0, [0xfe, 0xed, 0xfa, 0xcf])],
  [at(0, [0xce, 0xfa, 0xed, 0xfe])],
  [at(0, [0xcf, 0xfa, 0xed, 0xfe])],
  [at(0, [0xca, 0xfe, 0xba, 0xbe])],
  [at(0, ascii('#!'))],
];

const PDF_SIGNATURE: readonly Signature[] = [at(0, ascii('%PDF-'))];
const OCTET_STREAM = 'application/octet-stream';

const sniffImage = (head: Uint8Array): ImageMIME | undefined => IMAGE_SIGNATURES.find((entry) => matches(head, entry.signatures))?.mime;

const isDenylisted = (filename: string, denylist: readonly string[]): boolean => {
  // Judge the name as it will be stored, so control characters or trailing dots cannot hide the extension.
  const extension = extensionOf(normalizeFilename(filename));
  return denylist.some((entry) => entry === extension);
};

export const detectKind = (input: DetectInput, limits: KindLimits): Result<DetectedKind, AttachmentTooLargeError | AttachmentDeniedError> => {
  const { head, bytes } = input;
  if (isDenylisted(input.filename, limits.denylist)) return err(new AttachmentDeniedError('denylisted-extension'));
  if (EXECUTABLE_SIGNATURES.some((signatures) => matches(head, signatures))) return err(new AttachmentDeniedError('denylisted-content'));
  const image = sniffImage(head);
  if (image !== undefined && bytes <= limits.maxImageBytes) return ok({ kind: 'image', mime: image });
  if (bytes > limits.maxAttachmentBytes) return err(new AttachmentTooLargeError(bytes, limits.maxAttachmentBytes));
  return ok({ kind: 'file', mime: image ?? (matches(head, PDF_SIGNATURE) ? 'application/pdf' : OCTET_STREAM) });
};

/** ATTACHMENT_DENYLIST: comma-separated extensions; unset or blank means the default list. */
export const parseDenylist = (raw?: string): readonly string[] => {
  const entries = (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/^\.+/, ''))
    .filter((entry) => entry !== '');
  return entries.length === 0 ? DEFAULT_DENYLIST : entries;
};
