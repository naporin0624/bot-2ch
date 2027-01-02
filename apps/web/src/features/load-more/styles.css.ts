import { button } from '@bot-2ch/ui/button';
import { css } from '#styled/css';

export const more = css(button.raw({ variant: 'link' }), { alignSelf: 'center', touchReach: '3' });

export const failure = css({
  color: 'text.muted',
  textAlign: 'center',
});
