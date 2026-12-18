import { css } from '#styled/css';

export const root = css({
  containerType: 'inline-size',
});

export const list = css({
  listStyleType: 'none',
  counterReset: 'hot',
});

export const row = css({
  display: 'grid',
  gridTemplateColumns: '[2.5ch minmax(0, 1fr) auto]',
  alignItems: 'baseline',
  columnGap: '2',
  paddingBlock: '1',
  borderBlockEndWidth: '1px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'border.subtle',
  counterIncrement: 'hot',
  '&::before': {
    content: 'counter(hot)',
    color: 'text.secondary',
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'end',
  },
  '&[data-rank="1"]::before': { color: 'accent.base', fontWeight: 'semibold' },
});

export const main = css({
  display: 'flex',
  flexDirection: 'column',
  minWidth: '[0]',
});

export const title = css({
  color: 'bbs.link',
  wordBreak: '[auto-phrase]',
  overflowWrap: 'anywhere',
  '&:visited': { color: 'bbs.linkVisited' },
});

export const board = css({
  color: 'text.muted',
  fontSize: 'xs',
});

export const rate = css({
  color: 'text.secondary',
  fontSize: 'sm',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
});

export const empty = css({
  color: 'text.muted',
});
