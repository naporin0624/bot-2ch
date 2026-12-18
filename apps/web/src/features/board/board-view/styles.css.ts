import { css } from '#styled/css';

export const header = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
  marginBlockEnd: '3',
});

export const title = css({
  fontSize: 'xl',
  fontWeight: 'semibold',
});

export const description = css({
  color: 'text.secondary',
});

export const sorts = css({
  display: 'flex',
  gap: '3',
  fontSize: 'sm',
});

export const sort = css({
  color: 'bbs.link',
  '&[aria-current="page"]': { color: 'text.primary', fontWeight: 'semibold', textDecoration: 'none' },
});

export const listRoot = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '3',
  containerType: 'inline-size',
});

export const list = css({
  listStyleType: 'none',
  counterReset: 'thread',
});

export const row = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  columnGap: '2',
  paddingBlock: '1',
  borderBlockEndWidth: '1px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'border.subtle',
  counterIncrement: 'thread',
  '&::before': {
    content: 'counter(thread) ":"',
    color: 'text.secondary',
    fontVariantNumeric: 'tabular-nums',
  },
  '&[data-state="full"]': { color: 'text.muted' },
  '&[data-state="archived"]': { color: 'text.muted' },
});

export const threadTitle = css({
  color: 'bbs.link',
  wordBreak: '[auto-phrase]',
  overflowWrap: 'anywhere',
  '&:visited': { color: 'bbs.linkVisited' },
});

export const count = css({
  color: 'text.secondary',
  fontVariantNumeric: 'tabular-nums',
});

export const time = css({
  color: 'text.muted',
  fontSize: 'xs',
  fontVariantNumeric: 'tabular-nums',
  '@container (min-width: 32rem)': { marginInlineStart: 'auto' },
});

export const more = css({
  alignSelf: 'center',
  paddingBlock: '1',
  paddingInline: '4',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  bg: 'bg.surface',
  color: 'bbs.link',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'bg.hover' },
  '&[data-pending]': { color: 'text.muted', cursor: 'progress' },
});

export const empty = css({
  color: 'text.muted',
});

export const notice = css({
  fontSize: 'sm',
  color: 'text.primary',
  bg: 'danger.subtle',
  borderRadius: 'sm',
  paddingBlock: '2',
  paddingInline: '3',
});
