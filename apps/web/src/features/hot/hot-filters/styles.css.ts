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

export const switches = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '3',
});

export const windows = css({
  display: 'flex',
  gap: '1',
});

export const window = css({
  paddingBlock: '1',
  paddingInline: '3',
  fontSize: 'sm',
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

export const select = css({
  display: 'flex',
  alignItems: 'center',
  gap: '2',
  // RAC marks the Select root focus-visible with its trigger: only the trigger shows the ring.
  '&[data-focus-visible]::after': { content: 'none' },
});

export const selectTrigger = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '2',
  minWidth: '[10rem]',
  paddingBlock: '1',
  paddingInline: '2',
  bg: 'bg.canvas',
  color: 'text.primary',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  fontSize: 'sm',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'bg.muted' },
});

export const popover = css({
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  padding: '1',
  maxHeight: '[16rem]',
  overflowY: 'auto',
});

export const option = css({
  paddingBlock: '1',
  paddingInline: '2',
  fontSize: 'sm',
  color: 'text.secondary',
  cursor: 'pointer',
  '&[data-focused]': { bg: 'bg.muted', color: 'text.primary' },
  '&[data-selected]': { color: 'accent.base', fontWeight: 'semibold' },
});
