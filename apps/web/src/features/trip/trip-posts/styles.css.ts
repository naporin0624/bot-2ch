import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '3',
  containerType: 'inline-size',
});

export const heading = css({
  fontSize: 'lg',
  fontWeight: 'semibold',
});

export const list = css({
  listStyleType: 'none',
});

export const item = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  paddingBlock: '2',
  borderBlockEndWidth: '1px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'border.subtle',
});

export const link = css({
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 'targetMin',
  touchReach: '2',
  color: 'bbs.link',
  overflowWrap: 'anywhere',
  '&:visited': { color: 'bbs.linkVisited' },
});

export const meta = css({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: '2',
  color: 'text.muted',
  fontSize: 'xs',
  fontVariantNumeric: 'tabular-nums',
  overflowWrap: 'anywhere',
});

export const excerpt = css({
  color: 'text.secondary',
  overflowWrap: 'anywhere',
  whiteSpace: 'pre-wrap',
});

export const empty = css({
  color: 'text.muted',
});
