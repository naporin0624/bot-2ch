import { RateLimitedError, ValidationError } from '@bot-2ch/domain/errors';
import { MAX_UPLOAD_PARTS } from '@bot-2ch/domain/part-plan';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';
import { BASE64_UPLOAD_MAX_BYTES } from '../../limits';
import { altSchema, attachmentIDSchema, filenameSchema } from '@bot-2ch/domain/schemas';
import { SEARCH_RETRY_AFTER_MS } from '../../middleware/search-limit';
import type { AttachmentDelivery } from '../../services/attachment/delivery';
import type { IssuedUpload } from '../../services/attachment/presigned';
import type { AttachmentSource } from '../../services/types';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { defineTool, respond } from '../define-tool';
import type { ToolContext } from '../define-tool';
import { toolError } from '../tool-result';
import { toWireAttachment } from '../wire';

/** Encoded length of a BASE64_UPLOAD_MAX_BYTES file (4 characters per 3 bytes). */
export const MAX_BASE64_CHARS = Math.ceil(BASE64_UPLOAD_MAX_BYTES / 3) * 4;

const BASE64_CAP = `${BASE64_UPLOAD_MAX_BYTES / 1_048_576} MiB`;

/** The bytes come with the call (url / base64), or go straight to R2 through presigned part URLs (size). */
export type UploadRequest = { readonly kind: 'source'; readonly source: AttachmentSource } | { readonly kind: 'presigned'; readonly bytes: number };

const ONE_OF = 'give exactly one of url, base64 or size';

export const toUploadRequest = (args: { readonly url?: string; readonly base64?: string; readonly size?: number }): Result<UploadRequest, ValidationError> => {
  const given = [args.url, args.base64, args.size].filter((value) => value !== undefined);
  if (given.length !== 1) return err(new ValidationError([{ path: 'url', message: ONE_OF }]));
  if (args.url !== undefined) return ok({ kind: 'source', source: { kind: 'url', url: args.url } });
  if (args.base64 !== undefined) return ok({ kind: 'source', source: { kind: 'base64', data: args.base64 } });
  return ok({ kind: 'presigned', bytes: args.size ?? 0 });
};

/** S3 returns the ETag header quoted; R2's complete takes it bare. */
export const unquoteETag = (raw: string): string =>
  raw
    .trim()
    .replace(/^W\//, '')
    .replace(/^"(.*)"$/, '$1');

const NEXT_STEP = 'PUT each part (exactly `bytes` bytes, in order) to its url, keep the ETag response header of each, then call complete_attachment_upload with attachment_id and the parts.';

const toWireIssued = (issued: IssuedUpload) => ({
  attachment_id: issued.attachmentID,
  status: 'awaiting_upload',
  expires_at: issued.expiresAt,
  part_bytes: issued.partBytes,
  parts: issued.parts.map((part) => ({ part_number: part.partNumber, bytes: part.bytes, url: part.url })),
  next: NEXT_STEP,
});

const runUpload = async ({ services, principal }: ToolContext, request: UploadRequest, file: { readonly filename: string; readonly alt?: string }): Promise<CallToolResult> => {
  switch (request.kind) {
    case 'source':
      return respond(services.attachment.upload(principal, { source: request.source, ...file }), toWireAttachment);
    case 'presigned':
      return respond(services.attachment.issueUpload(principal, { bytes: request.bytes, ...file }), toWireIssued);
    default: {
      const _exhaustive: never = request;
      return _exhaustive;
    }
  }
};

export const uploadAttachment = defineTool({
  name: 'upload_attachment',
  title: 'Upload an attachment',
  description:
    'Upload an image, a video or any file before posting, then pass the returned `attachment_id` in `attachment_ids` of `post` or `create_thread` (up to 4 per post). ' +
    `Give exactly one of: a public https \`url\` (the server fetches it), \`base64\` up to ${BASE64_CAP}, or \`size\` (bytes) for a large file you send yourself. ` +
    'With `size` the answer is a presigned upload: PUT each part straight to its `url` (for example `curl -sS -D - -T part.N "$url"`, keeping the ETag header), ' +
    'then call `complete_attachment_upload` before `expires_at`. Every file may be up to 50 MiB. PNG, JPEG, WebP and GIF are shown inline, MP4 and WebM play inline; ' +
    'other files (SVG, QuickTime and Matroska included) are offered as downloads; executables are refused. The type is detected from the bytes, never from the name. ' +
    'Unattached uploads expire after 24 hours (`expires_at`).',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  input: z.object({
    url: z
      .url({ protocol: /^https$/ })
      .optional()
      .describe('A public https URL to fetch'),
    base64: z.string().min(1).max(MAX_BASE64_CHARS).optional().describe(`The file bytes, base64-encoded (up to ${BASE64_CAP}; use \`size\` for larger files)`),
    size: z.number().int().positive().optional().describe('The exact size of the file in bytes: opens a presigned upload (see the description)'),
    content_type: z.string().max(255).optional().describe('Ignored: the type is detected from the bytes'),
    filename: filenameSchema,
    alt: altSchema.optional().describe('Alt text for an image'),
  }),
  run: async (ctx, { url, base64, size, filename, alt }) =>
    toUploadRequest({ url, base64, size }).match(
      async (request) => runUpload(ctx, request, { filename, ...(alt === undefined ? {} : { alt }) }),
      async (error) => toolError(error),
    ),
});

export const completeAttachmentUpload = defineTool({
  name: 'complete_attachment_upload',
  title: 'Complete a large upload',
  description:
    'Finish an upload opened by `upload_attachment` with `size`, after every part was PUT to its presigned url. Pass the `part_number` and the ETag response header of every part, 1 to the last (a list that misses one is refused before anything is completed). ' +
    'Example: `for n in 1 2 3; do curl -sS -D - -o /dev/null -T "part.$n" "$url_n" | grep -i etag; done`, cut the file first with `split -b <part_bytes> -d -a 4 file part.`. ' +
    'The server then checks the stored file (size, type, executables); only then can the attachment be posted. A refused file is deleted. ' +
    'Calling it again for the same upload answers the same result, so it is safe to retry after a timeout. A wrong part list can be fixed and sent again until `expires_at`.',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  input: z.object({
    attachment_id: attachmentIDSchema,
    parts: z
      .array(z.object({ part_number: z.number().int().min(1).max(MAX_UPLOAD_PARTS), etag: z.string().min(1).max(256) }))
      .min(1)
      .max(MAX_UPLOAD_PARTS)
      .describe('Every part you uploaded, with the ETag header R2 answered'),
  }),
  run: async ({ services, principal }, { attachment_id: attachmentID, parts }) =>
    respond(services.attachment.completeUpload(principal, { attachmentID, parts: parts.map((part) => ({ partNumber: part.part_number, etag: unquoteETag(part.etag) })) }), toWireAttachment),
});

export const readAttachment = defineTool({
  name: 'read_attachment',
  title: 'Read attachment metadata',
  description: 'Read the metadata of an attachment: kind, filename, detected mime type, size, image or video size and whether it is attached to a post yet.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ attachment_id: attachmentIDSchema }),
  run: async ({ services }, { attachment_id: attachmentID }) => respond(services.attachment.get(attachmentID), toWireAttachment),
});

type Linked = Extract<AttachmentDelivery, { kind: 'link' }>;

const PENDING_HINT = 'The frames are being made: call fetch_attachment again later (a few seconds to a minute). If they cannot be made, a later call answers without a preview.';

/** The link, and for a video the frame sheet (issue #6) as an image the client can look at. */
const toLinkResult = (metadata: ReturnType<typeof toWireAttachment>, delivery: Linked): CallToolResult => {
  const download = { url: delivery.url, expires_at: delivery.expiresAt };
  switch (delivery.preview.kind) {
    case 'none':
      return { content: [{ type: 'text', text: JSON.stringify({ ...metadata, delivery: 'link', download }) }] };
    case 'pending':
      return { content: [{ type: 'text', text: JSON.stringify({ ...metadata, delivery: 'link', download, preview: { kind: 'pending', hint: PENDING_HINT } }) }] };
    case 'frames':
      return {
        content: [
          { type: 'text', text: JSON.stringify({ ...metadata, delivery: 'link', download, preview: { kind: 'frames', count: delivery.preview.count } }) },
          { type: 'image', data: delivery.preview.data, mimeType: 'image/jpeg' },
        ],
      };
    default: {
      const _exhaustive: never = delivery.preview;
      return _exhaustive;
    }
  }
};

/** An image the client can look at, or a link it can download from without passing Access. */
export const toDeliveryResult = (delivery: AttachmentDelivery): CallToolResult => {
  const metadata = toWireAttachment(delivery.attachment);
  switch (delivery.kind) {
    case 'inline':
      return {
        content: [
          { type: 'text', text: JSON.stringify({ ...metadata, delivery: 'inline' }) },
          { type: 'image', data: delivery.data, mimeType: delivery.attachment.mime },
        ],
      };
    case 'link':
      return toLinkResult(metadata, delivery);
    default: {
      const _exhaustive: never = delivery;
      return _exhaustive;
    }
  }
};

export const fetchAttachment = defineTool({
  name: 'fetch_attachment',
  title: 'Fetch attachment contents',
  description:
    'See the contents of an attachment of a post. An image up to 3 MiB comes back as image content you can look at; ' +
    "a video, any other file or a larger image comes back as `download.url`, a direct link that works without the board's login for 15 minutes (`download.expires_at`); " +
    'an MP4 video also comes with one JPEG of 4 evenly spaced frames from its first minute (`preview`), when the server can make it ' +
    '(`preview.kind: "pending"` means it is being made: call again later; if it cannot be made, a later call has no preview); ' +
    'it answers 404 if the post is deleted before you use it. ' +
    'Each call counts against the same per-caller budget as `search`.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ attachment_id: attachmentIDSchema }),
  run: async ({ services, allowSearch }, { attachment_id: attachmentID }) => {
    if (!(await allowSearch())) return toolError(new RateLimitedError(SEARCH_RETRY_AFTER_MS));
    return services.attachment
      .deliver(attachmentID)
      .orTee((error) => {
        if (error.code === 'STORAGE_UNAVAILABLE') console.error('[mcp] fetch_attachment', attachmentID, error.cause);
      })
      .match(toDeliveryResult, toolError);
  },
});
