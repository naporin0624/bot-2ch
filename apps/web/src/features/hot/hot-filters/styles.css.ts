import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '3',
  containerType: 'inline-size',
});

export const form = css({
  display: 'flex',
  alignItems: 'flex-end',
  gap: '2',
});

export const field = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  flex: '1',
});

export const label = css({
  fontSize: 'sm',
  color: 'text.secondary',
});

export const input = css({
  paddingBlock: '2',
  paddingInline: '3',
  bg: 'bg.subtle',
  color: 'text.primary',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  ringInset: 'field',
});

export const submit = css({
  paddingBlock: '2',
  paddingInline: '4',
  bg: 'accent.base',
  color: 'text.onAccent',
  fontWeight: 'semibold',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'accent.solidHover' },
});

export const row = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
  '@container (min-width: 32rem)': { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});

export const windows = css({
  display: 'flex',
  gap: '1',
});

export const window = css({
  paddingBlock: '1',
  paddingInline: '3',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  color: 'bbs.link',
  '&[aria-current="page"]': { bg: 'accent.base', color: 'text.onAccent', borderColor: 'accent.base', fontWeight: 'semibold' },
});

export const status = css({
  color: 'text.muted',
  fontSize: 'sm',
});
