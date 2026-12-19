import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '2',
  listStyleType: 'none',
});

export const item = css({
  display: 'flex',
});

export const imageButton = css({
  display: 'block',
  padding: '0',
  bg: 'transparent',
  cursor: 'zoom-in',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  '&[data-hovered]': { borderColor: 'border.emphasis' },
  '&[data-focus-visible]': { outline: '[2px solid var(--colors-accent-base)]', outlineOffset: '[2px]' },
});

export const image = css({
  display: 'block',
  maxWidth: '[min(100%, 20rem)]',
  maxHeight: '[16rem]',
  width: 'auto',
  height: 'auto',
  objectFit: 'contain',
  bg: 'bg.subtle',
});

export const videoFigure = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  maxWidth: '[min(100%, 32rem)]',
});

export const video = css({
  display: 'block',
  width: '[100%]',
  height: 'auto',
  maxHeight: '[24rem]',
  bg: 'bg.subtle',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
});

export const videoCaption = css({
  fontSize: 'sm',
});

export const videoDownload = css({
  display: 'inline-flex',
  gap: '1',
  color: 'bbs.link',
  '&:visited': { color: 'bbs.linkVisited' },
  '&[data-hovered]': { textDecoration: 'underline' },
});

export const chip = css({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '2',
  maxWidth: '[min(100%, 24rem)]',
  paddingBlock: '1',
  paddingInline: '2',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  bg: 'bg.surface',
  color: 'text.primary',
  fontSize: 'sm',
  textDecoration: 'none',
  '&[data-hovered]': { bg: 'bg.hover' },
});

export const kind = css({
  paddingInline: '1',
  bg: 'bg.muted',
  color: 'text.secondary',
  fontSize: 'xs',
  fontWeight: 'semibold',
});

export const name = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const size = css({
  flexShrink: '0',
  color: 'text.muted',
});
