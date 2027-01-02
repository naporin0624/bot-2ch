import { type KeyboardEvent, type ReactNode, useCallback, useState } from 'react';

const SCROLL_STEP_PX = 40;

const sideOf = (key: string): number => {
  switch (key) {
    case 'ArrowLeft':
      return -SCROLL_STEP_PX;
    case 'ArrowRight':
      return SCROLL_STEP_PX;
    default:
      return 0;
  }
};

/** WebKit moves a focused box up and down from the keyboard, but not sideways. Alt / Cmd + arrow and Shift + arrow (a selection) stay the browser's. */
export const scrollSideways = (event: KeyboardEvent<HTMLElement>): void => {
  const left = sideOf(event.key);
  if (left === 0 || event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  event.currentTarget.scrollBy({ left });
};

/** Whether what is in the box is wider than it, measured again when the box is resized or gets other children. */
const useOverflow = (children: ReactNode) => {
  const [isOverflowing, setOverflowing] = useState(false);
  const measure = useCallback(
    (box: HTMLElement | null) => {
      // jsdom has no ResizeObserver, and no layout to measure.
      if (box === null || children === undefined || typeof ResizeObserver === 'undefined') return undefined;
      const observer = new ResizeObserver(() => setOverflowing(box.scrollWidth > box.clientWidth));
      observer.observe(box);
      return () => observer.disconnect();
    },
    [children],
  );
  return { isOverflowing, measure };
};

export type ScrollBoxProps = {
  readonly as?: 'div' | 'pre';
  /** What the box holds, said while it is a stop. */
  readonly label: string;
  /** Has `overflowX: auto` and `ringInset: accent`. */
  readonly className: string;
  readonly children: ReactNode;
};

/** A box that scrolls sideways. While its content is wider than it, it is a named stop in the tab order, so the keyboard reaches the end of a line (WCAG 2.1.1). */
export const ScrollBox = ({ as: Box = 'div', label, className, children }: ScrollBoxProps): React.JSX.Element => {
  const { isOverflowing, measure } = useOverflow(children);
  if (!isOverflowing) {
    return (
      <Box ref={measure} className={className}>
        {children}
      </Box>
    );
  }
  return (
    // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a fieldset is for form controls, and a <pre> has to stay one
    <Box ref={measure} role="group" aria-label={label} tabIndex={0} className={className} onKeyDown={scrollSideways}>
      {children}
    </Box>
  );
};
