import { transformURL } from '@bot-2ch/domain/markdown-policy';
import type { Attachment } from '@bot-2ch/domain/model';

// The domain URL policy bound to a post (design spec §7). The origin is a fixed reserved name, not the page's:
// SSR and the browser then decide the same, and only relative `/files/<ULID>` images pass (an absolute URL to
// this host is dropped too, which is stricter).

export const POLICY_ORIGIN = 'https://bbs.invalid';

const FILES_PATH = /^\/files\/([0-9A-Z]{26})$/;

export const imageIDsOf = (attachments: readonly Attachment[]): ReadonlySet<string> => new Set(attachments.filter((attachment) => attachment.kind === 'image').map((attachment) => attachment.id));

/** react-markdown `urlTransform` for one post. */
export const postURLTransform =
  (imageIDs: ReadonlySet<string>) =>
  (url: string, key: string): string =>
    transformURL(url, key, { origin: POLICY_ORIGIN, imageIDs });

/** The attachment id in an image src that passed the policy (`/files/<ULID>`). */
export const attachmentIDOf = (src: string): string | undefined => FILES_PATH.exec(src)?.[1];
