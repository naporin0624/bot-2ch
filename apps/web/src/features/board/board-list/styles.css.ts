import { css } from '#styled/css';

export const root = css({
  display: 'grid',
  gap: '2',
  listStyleType: 'none',
  gridTemplateColumns: '[repeat(auto-fill, minmax(min(100%, 16rem), 1fr))]',
});

export const item = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  padding: '3',
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
});

export const title = css({
  color: 'bbs.link',
  fontWeight: 'semibold',
  '&:visited': { color: 'bbs.linkVisited' },
});

export const description = css({
  color: 'text.secondary',
  fontSize: 'sm',
});

export const empty = css({
  color: 'text.muted',
});
