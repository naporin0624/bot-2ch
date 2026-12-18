import { css } from '#styled/css';

export const root = css({
  cursor: 'pointer',
  '&[data-modified]': {
    color: 'accent.base',
  },
});
