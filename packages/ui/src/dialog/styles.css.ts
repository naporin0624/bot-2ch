import { css, cva } from '#styled/css';

export const overlay = css({
  position: 'fixed',
  top: '0',
  left: '0',
  width: 'screenW',
  height: 'screenH',
  bg: '[rgba(0,0,0,0.4)]',
  zIndex: '[200]',
});

export const root = css({
  position: 'fixed',
  top: '[50%]',
  left: '[50%]',
  transform: '[translate(-50%, -50%)]',
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  borderRadius: 'sm',
  padding: '3',
  zIndex: '[201]',
  width: '[240px]',
  boxShadow: 'lg',
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
});

export const title = css({
  fontSize: 'sm',
  fontWeight: 'semibold',
  color: 'text.primary',
});

export const actions = css({
  display: 'flex',
  justifyContent: 'flex-end',
  gap: '1',
});

export const dialogButton = cva({
  base: {
    padding: '1',
    paddingLeft: '2',
    paddingRight: '2',
    borderRadius: 'sm',
    fontSize: 'xs',
    cursor: 'pointer',
    borderWidth: '0',
  },
  variants: {
    variant: {
      cancel: {
        bg: 'transparent',
        color: 'text.muted',
        _hover: {
          color: 'text.primary',
          bg: 'bg.muted',
        },
      },
      confirm: {
        bg: 'accent.base',
        color: 'text.onAccent',
        '&:hover:not([data-disabled])': {
          bg: 'accent.solidHover',
        },
        _disabled: {
          bg: 'bg.muted',
          color: 'text.muted',
          cursor: 'not-allowed',
        },
      },
    },
  },
});
