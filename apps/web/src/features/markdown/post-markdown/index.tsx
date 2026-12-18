import { LINK_REL } from '@bot-2ch/domain/markdown-policy';
import type { Attachment, ImageAttachment, PostNo } from '@bot-2ch/domain/model';
import { type ComponentProps, type ComponentType, type ReactNode, memo, useMemo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import Markdown, { type Components } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { remarkDepthCap } from '../depth-cap';
import { remarkFootnotesAsText } from '../footnotes';
import { prepareMarkdown } from '../pre-parse';
import { remarkRawHTMLAsText } from '../raw-html';
import { remarkReplyAnchors } from '../reply-anchor';
import { sanitizeSchema } from '../sanitize-schema';
import { attachmentIDOf, imageIDsOf, postURLTransform } from '../url-policy';
import * as styles from './styles.css';

export type ReplyAnchorComponent = ComponentType<{ readonly no: PostNo; readonly children: ReactNode }>;

export type PostMarkdownProps = {
  readonly markdown: string;
  readonly attachments: readonly Attachment[];
  /** Renders a `>>N` anchor (the thread view passes one with the post preview popover). */
  readonly anchor: ReplyAnchorComponent;
};

const REMARK_PLUGINS = [remarkGfm, remarkFootnotesAsText, remarkRawHTMLAsText, remarkDepthCap, remarkReplyAnchors];
const REHYPE_PLUGINS: ComponentProps<typeof Markdown>['rehypePlugins'] = [[rehypeSanitize, sanitizeSchema]];

const replyNoOf = (value: unknown): PostNo | undefined => (typeof value === 'number' ? (value as PostNo) : undefined);

type LinkProps = ComponentProps<'a'> & { readonly node?: { readonly properties?: Readonly<Record<string, unknown>> } };

const createLink = (Anchor: ReplyAnchorComponent) => {
  const Link = ({ node, href, children }: LinkProps) => {
    const no = replyNoOf(node?.properties?.['dataReplyNo']);
    if (no !== undefined) return <Anchor no={no}>{children}</Anchor>;
    // A URL the policy dropped leaves the text without a link.
    if (href === undefined || href === '') return <span>{children}</span>;
    return (
      <a className={styles.link} href={href} rel={LINK_REL}>
        {children}
      </a>
    );
  };
  return Link;
};

const createImage = (images: ReadonlyMap<string, ImageAttachment>) => {
  const Image = ({ src, alt }: ComponentProps<'img'>) => {
    const image = typeof src === 'string' ? images.get(attachmentIDOf(src) ?? '') : undefined;
    if (image === undefined) return null;
    return (
      <img
        className={styles.image}
        src={`/files/${image.id}`}
        alt={alt === undefined || alt === '' ? (image.alt ?? '') : alt}
        width={image.width}
        height={image.height}
        loading="lazy"
        decoding="async"
      />
    );
  };
  return Image;
};

type Props<T extends keyof React.JSX.IntrinsicElements> = ComponentProps<T> & { readonly node?: unknown };

/** Headings inside a post must not join the page outline (one h1 per page): they render as a strong line. */
const Heading = ({ children }: Props<'h1'>) => <p className={styles.heading}>{children}</p>;

/** Element overrides: each element gets its own class (no child selectors) and the hast `node` is dropped. */
const ELEMENTS: Components = {
  p: ({ children }: Props<'p'>) => <p className={styles.paragraph}>{children}</p>,
  blockquote: ({ children }: Props<'blockquote'>) => <blockquote className={styles.quote}>{children}</blockquote>,
  pre: ({ children }: Props<'pre'>) => <pre className={styles.pre}>{children}</pre>,
  code: ({ children, className }: Props<'code'>) => <code className={`${styles.code} ${className ?? ''}`}>{children}</code>,
  ul: ({ children, className }: Props<'ul'>) => <ul className={`${styles.list} ${className ?? ''}`}>{children}</ul>,
  ol: ({ children, start }: Props<'ol'>) => (
    <ol className={styles.orderedList} start={start}>
      {children}
    </ol>
  ),
  table: ({ children }: Props<'table'>) => <table className={styles.table}>{children}</table>,
  th: ({ children }: Props<'th'>) => <th className={styles.cell}>{children}</th>,
  td: ({ children }: Props<'td'>) => <td className={styles.cell}>{children}</td>,
  hr: () => <hr className={styles.rule} />,
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
};

const imagesByID = (attachments: readonly Attachment[]): ReadonlyMap<string, ImageAttachment> =>
  new Map(attachments.flatMap((attachment) => (attachment.kind === 'image' ? [[attachment.id, attachment] as const] : [])));

const RenderedMarkdown = ({ markdown, attachments, anchor }: PostMarkdownProps) => {
  const urlTransform = useMemo(() => postURLTransform(imageIDsOf(attachments)), [attachments]);
  const components = useMemo((): Components => ({ ...ELEMENTS, a: createLink(anchor), img: createImage(imagesByID(attachments)) }), [anchor, attachments]);
  const source = useMemo(() => prepareMarkdown(markdown), [markdown]);
  return (
    <Markdown remarkPlugins={REMARK_PLUGINS} rehypePlugins={REHYPE_PLUGINS} urlTransform={urlTransform} components={components}>
      {source}
    </Markdown>
  );
};

const logRenderError = (error: unknown) => console.error('[post-markdown]', error);

/** A post body (design spec §7): GFM, no raw HTML, the URL policy, `>>N` anchors and the nesting cap. One body that
 * still fails to render falls back to its source text instead of taking the thread down. */
export const PostMarkdown = memo(({ markdown, attachments, anchor }: PostMarkdownProps) => {
  const resetKeys = useMemo(() => [markdown], [markdown]);
  return (
    <div className={styles.root}>
      <ErrorBoundary fallback={<p className={styles.paragraph}>{markdown}</p>} onError={logRenderError} resetKeys={resetKeys}>
        <RenderedMarkdown markdown={markdown} attachments={attachments} anchor={anchor} />
      </ErrorBoundary>
    </div>
  );
});
PostMarkdown.displayName = 'PostMarkdown';
