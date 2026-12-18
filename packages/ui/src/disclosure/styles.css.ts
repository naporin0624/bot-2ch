import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
});

export const headerRow = css({
  display: 'flex',
  alignItems: 'center',
  '&[data-level="2"]': { paddingLeft: '2' },
});

export const trigger = css({
  display: 'flex',
  alignItems: 'center',
  gap: '1',
  padding: '1',
  flex: '1',
  fontSize: 'xs',
  fontWeight: 'semibold',
  color: 'text.muted',
  textTransform: 'uppercase',
  cursor: 'pointer',
  bg: 'transparent',
  borderWidth: '0',
  outline: 'none',
  textAlign: 'left',
  _hover: {
    color: 'text.secondary',
  },
});

export const headerAction = css({
  flexShrink: '0',
  paddingRight: '1',
});

export const arrow = css({
  display: 'inline-block',
  width: '[0]',
  height: '[0]',
  borderLeft: '[4px solid transparent]',
  borderRight: '[4px solid transparent]',
  borderTop: '[5px solid currentColor]',
  transform: 'rotate(-90deg)',
  transitionProperty: '[transform]',
  transitionDuration: '[150ms]',
  transitionTimingFunction: '[ease-out]',
  '[aria-expanded="true"] > &': {
    transform: 'rotate(0deg)',
  },
});

export const panel = css({
  overflow: 'hidden',
  display: 'grid',
  gridTemplateRows: '[0fr]',
  transitionProperty: '[grid-template-rows]',
  transitionDuration: '[150ms]',
  transitionTimingFunction: '[ease-out]',
  '[data-expanded] > &': {
    gridTemplateRows: '[1fr]',
  },
});

export const panelInner = css({
  overflow: 'hidden',
});
