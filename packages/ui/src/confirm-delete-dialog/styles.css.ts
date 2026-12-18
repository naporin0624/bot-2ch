import { css } from '#styled/css';

export const trigger = css({
  alignSelf: 'flex-start',
  paddingBlock: '1',
  paddingInline: '3',
  borderRadius: 'sm',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'danger.base',
  bg: 'transparent',
  color: 'text.primary',
  fontSize: 'sm',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'danger.subtle' },
});

export const overlay = css({
  position: 'fixed',
  inset: '0',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '4',
  bg: '[oklch(0 0 0 / 0.5)]',
  zIndex: '[200]',
});

export const modal = css({
  width: 'full',
  maxWidth: '[28rem]',
  outline: 'none',
});

export const root = css({
  bg: 'bg.surface',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  borderRadius: 'md',
  boxShadow: 'lg',
  padding: '4',
  outline: 'none',
});

export const form = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '3',
});

export const title = css({
  fontSize: 'lg',
  fontWeight: 'semibold',
  color: 'text.primary',
});

export const description = css({
  fontSize: 'sm',
  color: 'text.secondary',
});

export const field = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
});

export const label = css({
  fontSize: 'sm',
  color: 'text.primary',
});

const control = {
  bg: 'bg.canvas',
  color: 'text.primary',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  borderRadius: 'sm',
  paddingBlock: '1',
  paddingInline: '2',
  fontSize: 'sm',
  '&[data-disabled]': { color: 'text.muted' },
} as const;

export const textArea = css({ ...control, resize: 'vertical' });

export const input = css({ ...control, fontFamily: 'mono' });

export const hint = css({
  fontSize: 'xs',
  fontFamily: 'mono',
  color: 'text.secondary',
});

export const error = css({
  fontSize: 'sm',
  color: 'text.primary',
  bg: 'danger.subtle',
  borderRadius: 'sm',
  paddingBlock: '1',
  paddingInline: '2',
});

export const actions = css({
  display: 'flex',
  justifyContent: 'flex-end',
  gap: '2',
});

export const cancel = css({
  paddingBlock: '1',
  paddingInline: '3',
  borderRadius: 'sm',
  borderWidth: '0',
  bg: 'transparent',
  color: 'text.secondary',
  fontSize: 'sm',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'bg.muted', color: 'text.primary' },
  '&[data-disabled]': { cursor: 'not-allowed', color: 'text.muted' },
});

export const submit = css({
  paddingBlock: '1',
  paddingInline: '3',
  borderRadius: 'sm',
  borderWidth: '0',
  bg: 'danger.solid',
  color: 'text.onDanger',
  fontSize: 'sm',
  fontWeight: 'semibold',
  cursor: 'pointer',
  '&[data-disabled]': { bg: 'bg.muted', color: 'text.muted', cursor: 'not-allowed' },
});
