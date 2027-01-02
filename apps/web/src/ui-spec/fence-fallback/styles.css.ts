import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  marginBlock: '3',
  paddingBlock: '2',
  paddingInline: '3',
  borderInlineStartWidth: '2px',
  borderInlineStartStyle: 'solid',
  borderInlineStartColor: 'border.default',
});

export const notice = css({
  fontSize: 'sm',
  fontWeight: 'medium',
  color: 'text.secondary',
});

export const summary = css({
  fontSize: 'sm',
  color: 'text.primary',
  overflowWrap: 'anywhere',
});

export const details = css({
  fontSize: 'xs',
  color: 'text.secondary',
});

export const detailsSummary = css({
  paddingBlock: '[calc((token(sizes.targetMin) - 1lh) / 2)]',
  touchReach: '2',
  cursor: 'pointer',
  color: 'text.muted',
  _hover: { color: 'text.secondary' },
});

/** The spec's JSON, as the post's code blocks show code. */
export const pre = css({
  maxWidth: 'full',
  marginTop: '2',
  padding: '3',
  overflowX: 'auto',
  ringInset: 'accent',
  bg: 'bg.subtle',
  lineHeight: 'tight',
});

export const code = css({
  fontFamily: 'code',
  fontSize: 'sm',
});
