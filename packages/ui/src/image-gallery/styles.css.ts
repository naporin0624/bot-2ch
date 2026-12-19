import { css } from '#styled/css';

export const overlay = css({
  position: 'fixed',
  inset: '0',
  zIndex: '[200]',
  bg: '[color-mix(in oklch, var(--colors-bg-subtle) 94%, transparent)]',
});

// The frame is sized by the viewport only, so neither the image nor the end of the list moves it.
export const modal = css({
  position: 'fixed',
  inset: '0',
  outline: 'none',
});

export const root = css({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr) auto',
  gridTemplateRows: 'auto minmax(0, 1fr) auto',
  gap: '2',
  width: 'full',
  height: '[100dvh]',
  padding: '3',
  outline: 'none',
  color: 'text.primary',
});

export const topBar = css({
  gridColumn: '1 / -1',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '2',
});

export const counter = css({
  fontSize: 'sm',
  color: 'text.secondary',
  fontVariantNumeric: 'tabular-nums',
});

const control = css.raw({
  display: 'grid',
  placeItems: 'center',
  minWidth: '[2.75rem]',
  minHeight: '[2.75rem]',
  borderRadius: 'sm',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.subtle',
  bg: 'bg.surface',
  color: 'text.primary',
  fontSize: 'lg',
  cursor: 'pointer',
  '&[data-hovered]': { bg: 'bg.muted', borderColor: 'border.emphasis' },
  '&[data-focus-visible]': { outline: '[2px solid var(--colors-accent-base)]', outlineOffset: '[2px]' },
});

export const close = css(control);

// At an end the button stays in its column (dimmed, still focusable), so the stage never shifts.
export const step = css(control, {
  alignSelf: 'center',
  '&[data-end]': { opacity: '0.3', cursor: 'default' },
});

// A size container: the image box is computed from the stage, never the other way round.
export const stage = css({
  gridColumn: '2',
  containerType: 'size',
  display: 'grid',
  placeItems: 'center',
  minWidth: '[0]',
  minHeight: '[0]',
  margin: '0',
  overflow: 'hidden',
});

// The largest box of the image's aspect ratio that fits the stage, known before the bytes arrive.
// Without a known size the image fills the stage and object-fit keeps it whole.
export const image = css({
  display: 'block',
  width: '[min(100cqw, calc(100cqh * var(--gallery-ratio)))]',
  height: 'auto',
  objectFit: 'contain',
  '&:not([width])': { width: '[100cqw]', height: '[100cqh]' },
});

export const bottomBar = css({
  gridColumn: '1 / -1',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '3',
  fontSize: 'sm',
});

export const filename = css({
  minWidth: '[0]',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: 'text.secondary',
});

export const original = css({
  flexShrink: '0',
  color: 'accent.base',
  textDecoration: 'underline',
  '&[data-focus-visible]': { outline: '[2px solid var(--colors-accent-base)]', outlineOffset: '[2px]' },
});

export const trigger = css({
  display: 'block',
  padding: '0',
  borderWidth: '0',
  bg: 'transparent',
  cursor: 'zoom-in',
  '&[data-focus-visible]': { outline: '[2px solid var(--colors-accent-base)]', outlineOffset: '[2px]' },
});
