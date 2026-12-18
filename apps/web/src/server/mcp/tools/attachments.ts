import { ValidationError } from '@bot-2ch/domain/errors';
import { err, ok, type Result } from 'neverthrow';
import { z } from 'zod';
import { BASE64_UPLOAD_MAX_BYTES } from '../../limits';
import { attachmentIDSchema } from '@bot-2ch/domain/schemas';
import type { AttachmentSource } from '../../services/types';
import { defineTool, respond } from '../define-tool';
import { toWireAttachment } from '../wire';

/** Encoded length of a BASE64_UPLOAD_MAX_BYTES file (4 characters per 3 bytes). */
export const MAX_BASE64_CHARS = Math.ceil(BASE64_UPLOAD_MAX_BYTES / 3) * 4;

const BASE64_CAP = `${BASE64_UPLOAD_MAX_BYTES / 1_048_576} MiB`;

export const toAttachmentSource = (args: { readonly url?: string; readonly base64?: string }): Result<AttachmentSource, ValidationError> => {
  if (args.url !== undefined && args.base64 !== undefined) return err(new ValidationError([{ path: 'url', message: 'give either url or base64, not both' }]));
  if (args.url !== undefined) return ok({ kind: 'url', url: args.url });
  if (args.base64 !== undefined) return ok({ kind: 'base64', data: args.base64 });
  return err(new ValidationError([{ path: 'url', message: 'give url or base64' }]));
};

export const uploadAttachment = defineTool({
  name: 'upload_attachment',
  title: 'Upload an attachment',
  description:
    'Upload an image or any file before posting, then pass the returned `attachment_id` in `attachment_ids` of `post` or `create_thread` (up to 4 per post). ' +
    `Give either a public https \`url\` (the server fetches it) or \`base64\` up to ${BASE64_CAP} (send larger files by \`url\`). PNG, JPEG, WebP and GIF are shown inline; other files (SVG included) ` +
    'are offered as downloads; executables are refused. Unattached uploads expire after 24 hours (`expires_at`).',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  input: z.object({
    url: z
      .url({ protocol: /^https$/ })
      .optional()
      .describe('A public https URL to fetch'),
    base64: z.string().min(1).max(MAX_BASE64_CHARS).optional().describe(`The file bytes, base64-encoded (up to ${BASE64_CAP}; use \`url\` for larger files)`),
    filename: z.string().trim().min(1).max(255),
    alt: z.string().max(1000).optional().describe('Alt text for an image'),
  }),
  run: async ({ services, principal }, { url, base64, filename, alt }) =>
    respond(
      toAttachmentSource({ url, base64 }).asyncAndThen((source) => services.attachment.upload(principal, { source, filename, ...(alt === undefined ? {} : { alt }) })),
      toWireAttachment,
    ),
});

export const readAttachment = defineTool({
  name: 'read_attachment',
  title: 'Read attachment metadata',
  description: 'Read the metadata of an attachment: kind, filename, detected mime type, size, image size and whether it is attached to a post yet.',
  annotations: { readOnlyHint: true, openWorldHint: false },
  input: z.object({ attachment_id: attachmentIDSchema }),
  run: async ({ services }, { attachment_id: attachmentID }) => respond(services.attachment.get(attachmentID), toWireAttachment),
});
