import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  margin: '0',
  padding: '2',
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  maxWidth: 'full',
});

export const title = css({
  fontSize: 'sm',
  fontWeight: 'semibold',
  color: 'text.primary',
});

export const plotRoot = css({
  maxWidth: 'full',
  overflowX: 'auto',
});

export const legendRoot = css({
  display: 'flex',
  flexWrap: 'wrap',
  rowGap: '1',
  columnGap: '3',
  listStyle: 'none',
  margin: '0',
  padding: '0',
  fontSize: 'xs',
  color: 'text.secondary',
});

export const legendItem = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '1',
});

export const swatch = css({
  display: 'inline-block',
  width: '[0.75rem]',
  height: '[0.75rem]',
  flexShrink: '0',
  bg: 'chart.series.1',
  '&[data-series="2"]': { bg: 'chart.series.2' },
  '&[data-series="3"]': { bg: 'chart.series.3' },
  '&[data-series="4"]': { bg: 'chart.series.4' },
  '&[data-series="5"]': { bg: 'chart.series.5' },
  '&[data-series="6"]': { bg: 'chart.series.6' },
  '&[data-series="7"]': { bg: 'chart.series.7' },
  '&[data-series="8"]': { bg: 'chart.series.8' },
});

export const marker = css({
  width: '[1rem]',
  height: '[1rem]',
  flexShrink: '0',
});

export const details = css({
  fontSize: 'xs',
  color: 'text.secondary',
});

export const summary = css({
  // Keeps the marker, which a flex box would drop.
  paddingBlock: '[calc((token(sizes.targetMin) - 1lh) / 2)]',
  touchReach: '2',
  cursor: 'pointer',
  color: 'text.muted',
  _hover: { color: 'text.secondary' },
});

export const tableRoot = css({
  marginTop: '2',
  maxWidth: 'full',
  overflowX: 'auto',
  ringInset: 'accent',
});

export const table = css({
  borderCollapse: 'collapse',
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
});

export const headCell = css({
  paddingX: '2',
  paddingY: '1',
  textAlign: 'left',
  fontWeight: 'semibold',
  color: 'text.primary',
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border.default',
});

export const cell = css({
  paddingX: '2',
  paddingY: '1',
  borderBottomWidth: '1px',
  borderBottomStyle: 'solid',
  borderBottomColor: 'border.subtle',
});

export const tableCaption = css({ srOnly: true });
