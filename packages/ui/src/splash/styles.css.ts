import { css } from '#styled/css';

export const root = css({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4',
  width: 'full',
  height: 'full',
  overflow: 'hidden',
});

/** The icon's three layers, each offset one step down and right of the one behind it. */
export const markRoot = css({
  '--splash-step': '12px',
  '--splash-tile': '40px',
  display: 'block',
  position: 'relative',
  width: '[calc(var(--splash-tile) + var(--splash-step) * 2)]',
  height: '[calc(var(--splash-tile) + var(--splash-step) * 2)]',
});

export const layer = css({
  position: 'absolute',
  width: '[var(--splash-tile)]',
  height: '[var(--splash-tile)]',
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border.default',
  animationDuration: '[2.4s]',
  animationIterationCount: 'infinite',
  animationFillMode: 'both',
  animationTimingFunction: '[cubic-bezier(0.22, 1, 0.36, 1)]',
  '&[data-layer="back"]': { top: '0', left: '0', bg: 'bg.surface' },
  '&[data-layer="middle"]': {
    top: '[var(--splash-step)]',
    left: '[var(--splash-step)]',
    bg: 'bg.elevated',
    animationName: 'splashMiddle',
    _motionReduce: { animationName: '[none]' },
  },
  '&[data-layer="front"]': {
    top: '[calc(var(--splash-step) * 2)]',
    left: '[calc(var(--splash-step) * 2)]',
    bg: 'accent.base',
    borderColor: 'accent.base',
    boxShadow: 'glowAccent',
    animationName: 'splashFront',
    _motionReduce: { animationName: '[none]' },
  },
});

export const announcement = css({ srOnly: true });

export const wordmark = css({
  color: 'text.secondary',
  fontSize: 'xs',
  letterSpacing: '[0.4em]',
  paddingLeft: '[0.4em]',
});
