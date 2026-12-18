import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '0',
});

export const trigger = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  width: 'full',
  padding: '2',
  bg: 'bg.canvas',
  color: 'text.primary',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  borderRadius: 'sm',
  fontSize: 'sm',
  cursor: 'pointer',
  '&[data-hovered]:not([data-pressed])': { bg: 'bg.muted' },
  '&[data-pressed]': { bg: 'bg.subtle' },
  '&[data-focused]': { borderColor: 'accent.base' },
});

export const popover = css({
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  borderRadius: 'sm',
  padding: '1',
  zIndex: '[100]',
  maxHeight: '[200px]',
  overflowY: 'auto',
});

export const listBox = css({
  outline: 'none',
});

export const listBoxItem = css({
  padding: '2',
  fontSize: 'sm',
  color: 'text.secondary',
  borderRadius: 'sm',
  cursor: 'pointer',
  outline: 'none',
  '&[data-focused]:not([data-selected])': { bg: 'bg.muted', color: 'text.primary' },
  '&[data-selected]': { color: 'accent.base', fontWeight: 'medium' },
  '&[data-hovered]:not([data-selected])': { bg: 'bg.muted', color: 'text.primary' },
});
