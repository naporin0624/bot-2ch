import { LINK_REL } from '@bot-2ch/domain/markdown-policy';
import type { ShownAttachment, AttachmentID, ImageAttachment, PostNo } from '@bot-2ch/domain/model';
import { attachmentIDSchema } from '@bot-2ch/domain/schemas';
import { ScrollBox, scrollSideways } from '@bot-2ch/ui/scroll-box';
import { type CSSProperties, type ComponentProps, type ComponentType, type ReactNode, Suspense, memo, useMemo } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Link } from 'react-aria-components';
import Markdown, { type Components } from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { remarkBareURLEnd } from '../bare-url-end';
import { remarkLinearBrackets } from '../linear-brackets';
import { remarkLinearConstructs } from '../linear-constructs';
import { linearListItem } from '../linear-list-item';
import { remarkDepthCap } from '../depth-cap';
import { MAX_POST_CHARS } from '../highlight/budget';
import type { CodeHighlighter } from '../highlight/highlighter';
import { rehypeHighlightCode } from '../highlight/rehype-highlight';
import { useCodeHighlighter } from '../highlight-context';
import { remarkFootnotesAsText } from '../footnotes';
import { prepareMarkdown } from '../pre-parse';
import { remarkRawHTMLAsText } from '../raw-html';
import { remarkTableFillCap } from '../table-fill';
import { remarkMentions, tripPagePath } from '../mention-link';
import { useViewPolicy } from '../../share/view-policy';
import { remarkReplyAnchors } from '../reply-anchor';
import { sanitizeSchema } from '../sanitize-schema';
import { UIPostProvider } from '../../../ui-spec/post-context';
import { remarkUIFence, uiFenceLines } from '../../../ui-spec/remark-ui-fence';
import { UIFence } from '../../../ui-spec/ui-fence';
import { attachmentIDOf, imageIDsOf, postURLTransform } from '../url-policy';
import { MaskedMark } from '../../attachments/masked-mark';
import * as styles from './styles.css';

export type ReplyAnchorComponent = ComponentType<{ readonly no: PostNo; readonly children: ReactNode }>;

export type PostMarkdownProps = {
  readonly markdown: string;
  readonly attachments: readonly ShownAttachment[];
  /** Renders a `>>N` anchor (the thread view passes one with the post preview popover). */
  readonly anchor: ReplyAnchorComponent;
  /** Code characters this post may highlight (the thread page shares a page budget; default: the post cap). */
  readonly highlightChars?: number;
  /** Draw top-level ```ui fences (default). A Text inside a ui spec turns it off: no fences inside fences. */
  readonly allowUIFences?: boolean;
};

type PluggableList = NonNullable<ComponentProps<typeof Markdown>['remarkPlugins']>;

const REMARK_PLUGINS: PluggableList = [
  remarkGfm,
  remarkLinearBrackets,
  remarkLinearConstructs,
  remarkBareURLEnd,
  remarkTableFillCap,
  remarkFootnotesAsText,
  remarkRawHTMLAsText,
  remarkDepthCap,
  remarkReplyAnchors,
  remarkMentions,
];
/** The remark plugins of a post body that draws its ui fences, for the body as written (exported for the fence differential test). */
export const remarkPluginsWithUI = (markdown: string): PluggableList => [
  remarkGfm,
  remarkLinearBrackets,
  remarkLinearConstructs,
  remarkBareURLEnd,
  remarkTableFillCap,
  [remarkUIFence, { writtenLines: uiFenceLines(markdown) }],
  remarkFootnotesAsText,
  remarkRawHTMLAsText,
  remarkDepthCap,
  remarkReplyAnchors,
  remarkMentions,
];
type RehypePlugins = NonNullable<ComponentProps<typeof Markdown>['rehypePlugins']>;

const REMARK_REHYPE_OPTIONS: ComponentProps<typeof Markdown>['remarkRehypeOptions'] = { handlers: { listItem: linearListItem } };

const REHYPE_PLUGINS: RehypePlugins = [[rehypeSanitize, sanitizeSchema]];

/** Highlighting runs after the sanitizer, so it only adds Shiki's colour variables to what was allowed. */
const rehypePluginsFor = (highlighter: CodeHighlighter | undefined, charsLeft: number): RehypePlugins =>
  highlighter === undefined ? REHYPE_PLUGINS : [...REHYPE_PLUGINS, [rehypeHighlightCode, { highlighter, tokenClass: styles.token, charsLeft }]];

const replyNoOf = (value: unknown): PostNo | undefined => (typeof value === 'number' ? (value as PostNo) : undefined);

const mentionTripOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

/** `@◆trip`: a link to the trip's page (its posts and the posts that mention it), or plain text where there is none. */
const MentionLink = ({ trip, children }: { readonly trip: string; readonly children: ReactNode }) => {
  const { tripLinks } = useViewPolicy();
  if (!tripLinks) return <span>{children}</span>;
  return (
    <Link className={styles.mention} href={tripPagePath(trip)}>
      {children}
    </Link>
  );
};

type LinkProps = ComponentProps<'a'> & { readonly node?: { readonly properties?: Readonly<Record<string, unknown>> } };

/** A link to `/files/<ULID>` goes where this page serves files (the share page has its own path); others as written. */
const linkHref = (href: string, fileURL: (id: AttachmentID) => string): string => {
  const parsed = attachmentIDSchema.safeParse(attachmentIDOf(href));
  return parsed.success ? fileURL(parsed.data) : href;
};

const createLink = (Anchor: ReplyAnchorComponent) => {
  const Link = ({ node, href, children }: LinkProps) => {
    const { fileURL } = useViewPolicy();
    const no = replyNoOf(node?.properties?.['dataReplyNo']);
    if (no !== undefined) return <Anchor no={no}>{children}</Anchor>;
    const trip = mentionTripOf(node?.properties?.['dataMentionTrip']);
    if (trip !== undefined) return <MentionLink trip={trip}>{children}</MentionLink>;
    // A URL the policy dropped leaves the text without a link.
    if (href === undefined || href === '') return <span>{children}</span>;
    return (
      <a className={styles.link} href={linkHref(href, fileURL)} rel={LINK_REL}>
        {children}
      </a>
    );
  };
  return Link;
};

const ratioOf = ({ width, height }: ImageAttachment): CSSProperties => ({ '--image-ratio': width / height }) as CSSProperties;

const createImage = (images: ReadonlyMap<string, ImageAttachment>) => {
  const Image = ({ src, alt }: ComponentProps<'img'>) => {
    const { fileURL } = useViewPolicy();
    const image = typeof src === 'string' ? images.get(attachmentIDOf(src) ?? '') : undefined;
    if (image === undefined) return null;
    const picture = (
      <img
        className={styles.image}
        src={fileURL(image.id)}
        alt={alt === undefined || alt === '' ? (image.alt ?? '') : alt}
        width={image.width}
        height={image.height}
        loading="lazy"
        decoding="async"
        // oxlint-disable-next-line react/forbid-dom-props -- the ratio is a per-image value
        style={ratioOf(image)}
      />
    );
    if (!image.masked) return picture;
    return (
      <span className={styles.maskedImage}>
        {picture}
        <MaskedMark placement="corner" />
      </span>
    );
  };
  return Image;
};

type Props<T extends keyof React.JSX.IntrinsicElements> = ComponentProps<T> & { readonly node?: unknown };

/** Headings inside a post must not join the page outline (one h1 per page): they render as a strong line. */
const Heading = ({ children }: Props<'h1'>) => <p className={styles.heading}>{children}</p>;

/** `<ui-fence spec>` from remarkUIFence (the sanitizer lets only `spec` through). */
const UIFenceElement = ({ spec }: { readonly spec?: unknown }) => (typeof spec === 'string' ? <UIFence spec={spec} /> : null);

type PostComponents = Components & { readonly 'ui-fence': typeof UIFenceElement };

/** The box scrolls, not the page, and the table inside keeps its display (and so its roles). A stop in the tab order,
 * so the keyboard reaches it. A group, not a region: a thread can hold many tables. */
const ScrollingTable = ({ children }: Props<'table'>) => (
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role, jsx-a11y/no-noninteractive-tabindex, jsx-a11y/no-noninteractive-element-interactions -- a scroll box the keyboard must reach (WCAG 2.1.1)
  <div role="group" aria-label="表" tabIndex={0} className={styles.tableScroll} onKeyDown={scrollSideways}>
    <table className={styles.table}>{children}</table>
  </div>
);

/** Element overrides: each element gets its own class (no child selectors) and the hast `node` is dropped. */
const ELEMENTS: PostComponents = {
  'ui-fence': UIFenceElement,
  p: ({ children }: Props<'p'>) => <p className={styles.paragraph}>{children}</p>,
  blockquote: ({ children }: Props<'blockquote'>) => <blockquote className={styles.quote}>{children}</blockquote>,
  pre: ({ children }: Props<'pre'>) => (
    <ScrollBox as="pre" label="コード" className={styles.pre}>
      {children}
    </ScrollBox>
  ),
  code: ({ children, className }: Props<'code'>) => <code className={`${styles.code} ${className ?? ''}`}>{children}</code>,
  ul: ({ children, className }: Props<'ul'>) => <ul className={`${styles.list} ${className ?? ''}`}>{children}</ul>,
  ol: ({ children, start }: Props<'ol'>) => (
    <ol className={styles.orderedList} start={start}>
      {children}
    </ol>
  ),
  table: ScrollingTable,
  th: ({ children }: Props<'th'>) => (
    <th scope="col" className={styles.cell}>
      {children}
    </th>
  ),
  td: ({ children }: Props<'td'>) => <td className={styles.cell}>{children}</td>,
  hr: () => <hr className={styles.rule} />,
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
};

const imagesByID = (attachments: readonly ShownAttachment[]): ReadonlyMap<string, ImageAttachment> =>
  new Map(attachments.flatMap((attachment) => (attachment.kind === 'image' ? [[attachment.id, attachment] as const] : [])));

const RenderedMarkdown = ({ markdown, attachments, anchor, highlightChars = MAX_POST_CHARS, allowUIFences = true }: PostMarkdownProps) => {
  const urlTransform = useMemo(() => postURLTransform(imageIDsOf(attachments)), [attachments]);
  const components = useMemo((): PostComponents => ({ ...ELEMENTS, a: createLink(anchor), img: createImage(imagesByID(attachments)) }), [anchor, attachments]);
  const source = useMemo(() => prepareMarkdown(markdown), [markdown]);
  const remarkPlugins = useMemo(() => (allowUIFences ? remarkPluginsWithUI(markdown) : REMARK_PLUGINS), [allowUIFences, markdown]);
  const highlighter = useCodeHighlighter();
  const rehypePlugins = useMemo(() => rehypePluginsFor(highlighter, highlightChars), [highlighter, highlightChars]);
  return (
    <UIPostProvider anchor={anchor}>
      <Markdown remarkPlugins={remarkPlugins} remarkRehypeOptions={REMARK_REHYPE_OPTIONS} rehypePlugins={rehypePlugins} urlTransform={urlTransform} components={components}>
        {source}
      </Markdown>
    </UIPostProvider>
  );
};

const logRenderError = (error: unknown) => console.error('[post-markdown]', error);

/** A post body (design spec §7): GFM, no raw HTML, the URL policy, `>>N` anchors and the nesting cap. One body that
 * still fails to render falls back to its source text instead of taking the thread down. On the server only the
 * Suspense boundary catches (React streams its fallback and retries on the client); in the browser the ErrorBoundary does. */
export const PostMarkdown = memo(({ markdown, attachments, anchor, highlightChars, allowUIFences }: PostMarkdownProps) => {
  const resetKeys = useMemo(() => [markdown], [markdown]);
  const fallback = <p className={styles.paragraph}>{markdown}</p>;
  return (
    <div className={styles.root}>
      <ErrorBoundary fallback={fallback} onError={logRenderError} resetKeys={resetKeys}>
        {/* Nothing suspends here today: the Suspense is what stops a throw during SSR (React runs no ErrorBoundary there). */}
        <Suspense fallback={fallback}>
          <RenderedMarkdown markdown={markdown} attachments={attachments} anchor={anchor} highlightChars={highlightChars} allowUIFences={allowUIFences} />
        </Suspense>
      </ErrorBoundary>
    </div>
  );
});
PostMarkdown.displayName = 'PostMarkdown';
