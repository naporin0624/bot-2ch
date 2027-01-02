import { css } from '#styled/css';

export const root = css({
  minWidth: '[0]',
  width: 'full',
  maxWidth: 'postMeasure',
  lineHeight: 'post',
  wordBreak: '[auto-phrase]',
  overflowWrap: 'anywhere',
  color: 'text.primary',
});

export const paragraph = css({
  marginBlock: '2',
  whiteSpace: 'pre-wrap',
});

export const heading = css({
  marginBlock: '2',
  fontWeight: 'semibold',
});

export const quote = css({
  marginBlock: '2',
  paddingInlineStart: '3',
  borderInlineStartWidth: '2px',
  borderInlineStartStyle: 'solid',
  borderInlineStartColor: 'bbs.quote',
  color: 'bbs.quote',
});

export const pre = css({
  maxWidth: 'full',
  marginBlock: '2',
  padding: '3',
  overflowX: 'auto',
  ringInset: 'accent',
  bg: 'bg.subtle',
  fontFamily: 'aa',
  lineHeight: 'tight',
});

export const code = css({
  fontFamily: 'code',
  fontSize: 'sm',
});

/** A highlighted token: the site is dark only, so the dark variable applies (`--shiki-light` waits for a light theme). */
export const token = css({
  color: 'var(--shiki-dark)',
});

export const list = css({
  marginBlock: '2',
  paddingInlineStart: '5',
  listStyleType: 'disc',
});

export const orderedList = css({
  marginBlock: '2',
  paddingInlineStart: '5',
  listStyleType: 'decimal',
});

/** The table's own scroll box: a wide table moves inside it, never the page. */
export const tableScroll = css({
  maxWidth: 'full',
  marginBlock: '2',
  overflowX: 'auto',
  ringInset: 'accent',
});

export const table = css({
  borderCollapse: 'collapse',
});

/** One line per row: a wrapped cell loses its row on a phone. */
export const cell = css({
  whiteSpace: 'nowrap',
  paddingBlock: '1',
  paddingInline: '2',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
});

export const rule = css({
  marginBlock: '3',
  borderColor: 'border.subtle',
});

export const link = css({
  color: 'bbs.link',
  textDecoration: 'underline',
  '&:visited': { color: 'bbs.linkVisited' },
});

/** The ratio of the stored size: the box stays when the picture loads with other sides. */
export const image = css({
  display: 'block',
  maxWidth: 'full',
  height: 'auto',
  aspectRatio: '[var(--image-ratio)]',
  objectFit: 'contain',
  marginBlock: '2',
});

/** An image with its mark in the corner (a span: it lies inside a paragraph). */
export const maskedImage = css({
  display: 'block',
  position: 'relative',
  width: '[fit-content]',
  minWidth: '[5rem]',
  minHeight: '[2rem]',
  maxWidth: 'full',
});

/** `@◆trip`: reads as a name, not a URL. */
export const mention = css({
  color: 'bbs.link',
  fontWeight: 'semibold',
  textDecoration: 'none',
  '&[data-hovered]': { textDecoration: 'underline' },
});
