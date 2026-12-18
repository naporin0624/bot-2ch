import type { Attachment, FileAttachment, ImageAttachment } from '@bot-2ch/domain/model';
import { memo } from 'react';
import { Link } from 'react-aria-components';
import { fileKindLabel, formatBytes } from '../../format';
import * as styles from './styles.css';

const fileURL = (attachment: Attachment): string => `/files/${attachment.id}`;

// /files/:id is not a route: the image opens in a new tab and a file downloads, so the router never takes them.

/** Inline image; width / height reserve its box before it loads (no layout shift). */
const ImageItem = ({ image }: { readonly image: ImageAttachment }) => (
  <li className={styles.item}>
    <Link className={styles.imageLink} href={fileURL(image)} target="_blank" rel="noopener" aria-label={`画像を開く: ${image.filename}`}>
      <img className={styles.image} src={fileURL(image)} alt={image.alt ?? ''} width={image.width} height={image.height} loading="lazy" decoding="async" />
    </Link>
  </li>
);

/** Download chip: /files/:id answers files with Content-Disposition: attachment. */
const FileItem = ({ file }: { readonly file: FileAttachment }) => (
  <li className={styles.item}>
    <Link className={styles.chip} href={fileURL(file)} download={file.filename}>
      <span className={styles.kind}>{fileKindLabel(file.filename, file.mime)}</span>
      <span className={styles.name}>{file.filename}</span>
      <span className={styles.size}>{formatBytes(file.bytes)}</span>
    </Link>
  </li>
);

const AttachmentItem = ({ attachment }: { readonly attachment: Attachment }) => {
  switch (attachment.kind) {
    case 'image':
      return <ImageItem image={attachment} />;
    case 'file':
      return <FileItem file={attachment} />;
    default: {
      const _exhaustive: never = attachment;
      return _exhaustive;
    }
  }
};

/** A post's attachments (design spec §5): images inline, other files as download chips. */
export const AttachmentList = memo(({ attachments }: { readonly attachments: readonly Attachment[] }) => {
  if (attachments.length === 0) return null;
  return (
    <ul className={styles.root} aria-label="添付">
      {attachments.map((attachment) => (
        <AttachmentItem key={attachment.id} attachment={attachment} />
      ))}
    </ul>
  );
});
AttachmentList.displayName = 'AttachmentList';
