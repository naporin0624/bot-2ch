import { css } from '#styled/css';

export const root = css({
  minHeight: 'screenH',
  maxWidth: 'pageMax',
  marginInline: 'auto',
  paddingInline: '3',
  paddingBlockEnd: '8',
  bg: 'bg.canvas',
  color: 'text.primary',
  fontFamily: 'sans',
  fontSize: 'base',
  md: { paddingInline: '5' },
});

export const header = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  paddingBlock: '3',
  marginBlockEnd: '3',
  borderBlockEndWidth: '1px',
  borderBlockEndStyle: 'solid',
  borderBlockEndColor: 'border.subtle',
});

export const brand = css({
  fontWeight: 'semibold',
  fontSize: 'lg',
  color: 'text.primary',
  textDecoration: 'none',
});

export const navLink = css({
  color: 'bbs.link',
  fontSize: 'sm',
});

export const nav = css({
  display: 'flex',
  gap: '4',
});
