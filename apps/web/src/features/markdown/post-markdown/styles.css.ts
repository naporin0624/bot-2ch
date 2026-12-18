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

export const table = css({
  display: 'block',
  marginBlock: '2',
  overflowX: 'auto',
  borderCollapse: 'collapse',
});

export const cell = css({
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

export const image = css({
  display: 'block',
  maxWidth: 'full',
  height: 'auto',
  marginBlock: '2',
});

/** `@◆trip`: reads as a name, not a URL. */
export const mention = css({
  color: 'bbs.link',
  fontWeight: 'semibold',
  textDecoration: 'none',
  '&[data-hovered]': { textDecoration: 'underline' },
});
