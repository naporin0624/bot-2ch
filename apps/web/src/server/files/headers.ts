import type { Attachment } from '@bot-2ch/domain/model';

/** A lone surrogate makes encodeURIComponent throw; it becomes U+FFFD instead. */
const LONE_SURROGATE = /\p{Cs}/gu;

/** RFC 5987 `filename*` value: percent-encode everything outside attr-char. */
export const encodeRFC5987 = (value: string): string => encodeURIComponent(value.replace(LONE_SURROGATE, '\uFFFD')).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

const disposition = (attachment: Attachment): string => {
  const filename = `filename*=UTF-8''${encodeRFC5987(attachment.filename)}`;
  switch (attachment.kind) {
    case 'image':
      return `inline; ${filename}`;
    case 'file':
      return `attachment; ${filename}`;
    default: {
      const _exhaustive: never = attachment;
      return _exhaustive;
    }
  }
};

/** `/files/:id` response headers (design spec §5): the detected mime only, never sniffed, sandboxed, cached forever. */
export const fileHeaders = (attachment: Attachment): Record<string, string> => ({
  'Content-Type': attachment.mime,
  'Content-Length': String(attachment.bytes),
  'Content-Disposition': disposition(attachment),
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'private, max-age=31536000, immutable',
  ETag: `"${attachment.sha256}"`,
});
