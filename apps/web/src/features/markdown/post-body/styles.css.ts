import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '2',
  // A flex item defaults to min-width: auto, so a long code line would widen the post past the screen.
  minWidth: '[0]',
  maxWidth: 'full',
});

export const more = css({
  paddingBlock: '1',
  paddingInline: '3',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  bg: 'bg.surface',
  color: 'bbs.link',
  fontSize: 'sm',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'bg.hover' },
  '&[data-pending]': { color: 'text.muted', cursor: 'progress' },
  '&[data-failed]': { color: 'danger.base' },
});
