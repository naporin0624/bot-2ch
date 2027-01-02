import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
  paddingBlock: '3',
  paddingInline: '3',
  // Clear of the site header and the thread's bar, with its line.
  scrollMarginBlockStart: '[calc(var(--page-top, env(safe-area-inset-top)) + token(sizes.tap) + 1px)]',
  containerType: 'inline-size',
  minWidth: '[0]',
  // In the thread the text starts on the page's line, and the box, which shows as :target, is wider than it.
  '&[data-variant="list"]': { marginInline: '-3' },
  // Inside: the bar over the post and the edge of a phone would cut the ring outside it.
  ringInset: 'accent',
  '&:target': { bg: 'bbs.targetBg' },
});

export const headerRow = css({
  display: 'flex',
  alignItems: 'center',
  gap: '2',
});

export const header = css({
  flex: '1',
  minWidth: '[0]',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'baseline',
  columnGap: '3',
  rowGap: '1',
  fontSize: 'sm',
});

export const no = css({
  fontWeight: 'semibold',
  color: 'text.primary',
});

export const author = css({
  display: 'inline-flex',
  gap: '1',
  minWidth: '[0]',
  overflowWrap: 'anywhere',
  color: 'bbs.deleted',
});

export const name = css({
  color: 'bbs.name',
  fontWeight: 'semibold',
});

export const trip = css({
  // The name breaks; the trip, which tells who wrote it, stays whole.
  flexShrink: '0',
  color: 'bbs.trip',
});

export const time = css({
  color: 'text.muted',
  fontVariantNumeric: 'tabular-nums',
});

export const deleted = css({
  color: 'bbs.deleted',
  fontStyle: 'italic',
});

export const correction = css({
  color: 'text.muted',
  fontSize: 'sm',
});
