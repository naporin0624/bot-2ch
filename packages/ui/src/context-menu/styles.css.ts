import { css } from '#styled/css';

export const virtualTrigger = css({
  position: 'fixed',
  top: '[var(--ctx-top, 0)]',
  left: '[var(--ctx-left, 0)]',
  width: '[1px]',
  height: '[1px]',
  pointerEvents: 'none',
  visibility: 'hidden',
});

export const popover = css({
  // react-aria Popover positions itself via its internal usePopover hook.
  // No overrides required here; styling lives on the nested Dialog.
});

export const menu = css({
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  borderRadius: 'sm',
  padding: '1',
  minWidth: '[120px]',
  boxShadow: 'md',
  outline: 'none',
});

export const item = css({
  display: 'flex',
  alignItems: 'center',
  padding: '1',
  paddingLeft: '2',
  paddingRight: '3',
  fontSize: 'xs',
  color: 'text.secondary',
  borderRadius: 'sm',
  cursor: 'pointer',
  outline: 'none',
  width: 'full',
  bg: 'transparent',
  borderWidth: '0',
  textAlign: 'left',
  _hover: {
    bg: 'bg.muted',
    color: 'text.primary',
  },
  '&[data-danger]': {
    color: 'danger.base',
    _hover: {
      bg: 'danger.subtle',
      color: 'danger.base',
    },
  },
});
