import { iconButtonRow } from '@bot-2ch/ui/icon-button';
import { css, cx } from '#styled/css';

export const form = css({
  display: 'flex',
  alignItems: 'flex-end',
  // Under a finger the invisible part of the button's target is gap enough.
  gap: { base: '0', _finePointer: '2' },
  marginBlockEnd: '4',
});

/** As tall as the input, with the button in its middle: the rest of its target is over and under the row. */
export const submitRoot = cx(iconButtonRow({ size: 'lg', edge: 'end' }), css({ alignItems: 'center', height: 'targetMin' }));

export const field = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  flex: '1',
  minWidth: '[0]',
});

export const results = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
});

export const hits = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '2',
  listStyleType: 'none',
});

export const hit = css({
  display: 'flex',
});

export const hitBody = css({
  display: 'flex',
  flexDirection: 'column',
  gap: '1',
  flex: '1',
  minWidth: '[0]',
  padding: '3',
  bg: 'bg.surface',
});

export const hitTitle = css({
  fontSize: 'base',
  fontWeight: 'semibold',
});

export const hitLink = css({
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: 'targetMin',
  touchReach: '2',
  color: 'bbs.link',
  overflowWrap: 'anywhere',
  '&:visited': { color: 'bbs.linkVisited' },
});

export const excerpt = css({
  color: 'text.secondary',
  fontSize: 'sm',
  wordBreak: '[auto-phrase]',
  overflowWrap: 'anywhere',
});

export const status = css({
  color: 'text.muted',
});
