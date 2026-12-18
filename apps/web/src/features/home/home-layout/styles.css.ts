import { css } from '#styled/css';

// The page layout switches on the viewport (responsive-queries): two columns from md, tabs below it.

export const wide = css({
  display: 'none',
  md: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '6', alignItems: 'start' },
});

export const narrow = css({
  display: 'block',
  md: { display: 'none' },
});

export const block = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
});

export const headerRoot = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '2',
});

export const heading = css({
  fontSize: 'lg',
  fontWeight: 'semibold',
});

export const more = css({
  alignSelf: 'flex-end',
  color: 'bbs.link',
  '&:visited': { color: 'bbs.linkVisited' },
});

export const tabList = css({
  display: 'flex',
  borderBlockEndWidth: '1px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'border.default',
  marginBlockEnd: '3',
});

export const tab = css({
  flex: '1',
  paddingBlock: '2',
  textAlign: 'center',
  color: 'text.secondary',
  cursor: 'pointer',
  borderBlockEndWidth: '2px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'transparent',
  '&[data-hovered]': { bg: 'bg.hover' },
  '&[data-selected]': { color: 'text.primary', fontWeight: 'semibold', borderBlockEndColor: 'accent.base' },
});

/** RAC marks the Tabs root focus-visible while a tab is: only the tab itself shows the ring. */
export const tabs = css({
  '&[data-focus-visible]::after': { content: 'none' },
});
