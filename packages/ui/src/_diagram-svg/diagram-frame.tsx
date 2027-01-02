import type { ReactNode } from 'react';
import { scrollSideways } from '../scroll-box';
import * as styles from './styles.css';

/** Around the drawing, so that lines and arrows at its edge are not cut. */
const MARGIN = 8;

export type DiagramFrameProps = {
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly children: ReactNode;
};

/** The <svg> of a diagram at its own size, in a box that scrolls sideways. Children draw from 0,0 to width,height. */
export const DiagramFrame = ({ title, width, height, children }: DiagramFrameProps): React.JSX.Element => {
  const drawn = { width: Math.ceil(width) + MARGIN * 2, height: Math.ceil(height) + MARGIN * 2 };
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the arrow keys only scroll the box, which WebKit does not do itself
    <section
      aria-label={title}
      className={styles.scrollBox}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the keyboard can scroll the box only while it has focus
      tabIndex={0}
      onKeyDown={scrollSideways}
    >
      {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an inline <svg> has no native img role */}
      <svg role="img" aria-label={title} width={drawn.width} height={drawn.height} viewBox={`${-MARGIN} ${-MARGIN} ${drawn.width} ${drawn.height}`} className={styles.svg}>
        {children}
      </svg>
    </section>
  );
};
