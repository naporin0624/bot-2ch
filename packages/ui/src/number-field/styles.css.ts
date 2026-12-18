import { css } from '#styled/css';

export const root = css({
  width: 'full',
  padding: '1',
  bg: 'bg.canvas',
  color: 'text.primary',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  borderRadius: 'sm',
  fontSize: 'xs',
  '&[disabled]': {
    opacity: 0.5,
    cursor: 'not-allowed',
  },
});
