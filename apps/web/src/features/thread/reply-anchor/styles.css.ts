import { css } from '#styled/css';

export const anchor = css({
  display: 'inline',
  padding: '0',
  bg: 'transparent',
  color: 'bbs.anchor',
  textDecoration: 'underline',
  font: 'inherit',
  cursor: 'pointer',
  '&[data-hovered]': { textDecorationThickness: '2px' },
});

export const popover = css({
  // A positioned popover shrinks to fit its content, so the post inside got squeezed: give it the measure outright.
  width: '[min(90vw, 40rem)]',
  maxWidth: '[min(90vw, 40rem)]',
  maxHeight: '[60vh]',
  overflowY: 'auto',
  bg: 'bg.elevated',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  boxShadow: 'lg',
});

export const dialog = css({
  display: 'flex',
  flexDirection: 'column',
  outline: 'none',
});

export const status = css({
  padding: '3',
  color: 'text.muted',
});

export const jump = css({
  alignSelf: 'flex-end',
  paddingBlock: '1',
  paddingInline: '3',
  color: 'bbs.link',
  fontSize: 'sm',
});
