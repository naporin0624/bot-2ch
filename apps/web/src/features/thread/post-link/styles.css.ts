import { css } from '#styled/css';

/**
 * One height with links and without. Under a finger a link reaches past its box to a 44 px target, which the space
 * between rows (24 + 20) and between links keeps apart.
 */
export const line = css({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: '2',
  rowGap: { base: '5', _finePointer: '1' },
  minWidth: '[0]',
  minHeight: 'targetMin',
  color: 'text.muted',
  fontSize: 'sm',
  '& :is(a, button)': {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: 'targetMin',
    whiteSpace: 'nowrap',
  },
  // 8 px up, where the target of the post's ⋯ menu ends, and the rest down.
  '& :is(a, button)::before': {
    content: { base: '""', _finePointer: 'none' },
    position: 'absolute',
    insetBlockStart: '-2',
    height: 'tap',
    insetInlineStart: '[50%]',
    width: 'full',
    minWidth: 'tap',
    transform: 'translateX(-50%)',
  },
});

export const item = css({
  display: 'inline-flex',
  alignItems: 'center',
  columnGap: '2',
  minWidth: '[0]',
  maxWidth: 'full',
  // At the end of a row the margin is out of sight, where a gap before the next link would indent it.
  '&:not(:last-child)': { marginInlineEnd: { base: '4', _finePointer: '0' } },
});

export const otherThread = css({
  minWidth: '[0]',
  color: 'bbs.link',
  textDecoration: 'underline',
});

/**
 * Takes the width of the nearest container, which every place of a link has to be in.
 * The ellipsis is for a title of unusually wide letters; any other is cut to fit.
 */
export const title = css({
  minWidth: '[0]',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  '&[data-width="narrow"]': { '@container (min-width: 320px)': { display: 'none' } },
  '&[data-width="medium"]': { '@container (max-width: 319.98px)': { display: 'none' }, '@container (min-width: 480px)': { display: 'none' } },
  '&[data-width="wide"]': { '@container (max-width: 479.98px)': { display: 'none' } },
});

/** For screen readers, which get the whole title. */
export const rest = css({ srOnly: true });

export const number = css({ flexShrink: '0' });

export const tail = css({ flexShrink: '0', whiteSpace: 'nowrap' });
