import { css } from '#styled/css';

export const group = css({
  display: 'inline-flex',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
});

export const option = css({
  paddingBlock: '1',
  paddingInline: '3',
  fontSize: 'sm',
  color: 'bbs.link',
  cursor: 'pointer',
  '& + &': { borderInlineStartWidth: '1px', borderInlineStartStyle: 'solid', borderInlineStartColor: 'border.default' },
  '&[data-hovered]': { bg: 'bg.hover' },
  '&[data-selected]': { bg: 'accent.base', color: 'text.onAccent', fontWeight: 'semibold' },
});
