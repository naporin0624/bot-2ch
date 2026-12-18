import { css } from '#styled/css';

export const fieldRow = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '0',
  marginBottom: '1',
});

export const fieldLabel = css({
  display: 'flex',
  justifyContent: 'space-between',
  fontSize: 'xs',
  color: 'text.secondary',
  cursor: 'default',
  '&[data-modified]': {
    color: 'accent.base',
  },
});
