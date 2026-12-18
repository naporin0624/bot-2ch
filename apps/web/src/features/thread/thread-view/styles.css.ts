import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '3',
});

export const header = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
});

export const title = css({
  fontSize: 'xl',
  fontWeight: 'semibold',
  color: 'text.primary',
  wordBreak: '[auto-phrase]',
  overflowWrap: 'anywhere',
});

export const notice = css({
  paddingBlock: '2',
  paddingInline: '3',
  bg: 'bg.surface',
  color: 'text.secondary',
  fontSize: 'sm',
});

export const older = css({
  alignSelf: 'center',
  paddingBlock: '1',
  paddingInline: '4',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  bg: 'bg.surface',
  color: 'bbs.link',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'bg.hover' },
  '&[data-pending]': { color: 'text.muted', cursor: 'progress' },
});

export const posts = css({
  display: 'flex',
  flexDirection: 'column',
  listStyleType: 'none',
});

export const post = css({
  borderBlockEndWidth: '1px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'border.subtle',
});

export const start = css({
  height: '[1px]',
});

/** Zero-height and sticky: the badge floats over the list without taking space in it. */
export const badgeRoot = css({
  position: 'sticky',
  insetBlockStart: '4',
  zIndex: 'sticky',
  height: '[0]',
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'center',
  overflow: 'visible',
  pointerEvents: 'none',
});

export const badge = css({
  pointerEvents: 'auto',
  paddingBlock: '2',
  paddingInline: '4',
  borderRadius: 'full',
  bg: 'accent.base',
  color: 'text.onAccent',
  fontWeight: 'semibold',
  boxShadow: 'md',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'accent.solidHover' },
});
