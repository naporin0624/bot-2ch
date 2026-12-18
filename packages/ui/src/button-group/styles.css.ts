import { css } from '#styled/css';

export const group = css({
  display: 'flex',
  flexDirection: 'row',
  gap: '1',
});

export const button = css({
  flex: '1',
  minWidth: '[0]',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '[6px 8px]',
  bg: 'transparent',
  color: 'text.muted',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  fontSize: 'sm',
  cursor: 'pointer',
  borderRadius: 'sm',
  whiteSpace: 'nowrap',
  '&[data-hovered]:not([data-selected])': { color: 'text.primary' },
  '&[data-selected]': {
    color: 'accent.base',
    borderColor: 'accent.base',
    fontWeight: 'semibold',
  },
});
