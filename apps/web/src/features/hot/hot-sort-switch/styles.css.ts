import { css } from '#styled/css';

export const root = css({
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
  '&:nth-child(n + 2)': { borderInlineStartWidth: '1px', borderInlineStartStyle: 'solid', borderInlineStartColor: 'border.default' },
  '&[data-hovered]:not([data-selected])': { bg: 'bg.hover' },
  '&[data-selected]': { bg: 'accent.base', color: 'text.onAccent', fontWeight: 'semibold' },
});
