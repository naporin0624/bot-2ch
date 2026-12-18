// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ContextMenu, ContextMenuItem } from './index';
import * as styles from './styles.css';

const findVirtualTrigger = (): HTMLElement | null => {
  const classes: string[] = styles.virtualTrigger.split(' ').filter((c) => c.length > 0);
  const candidates = document.body.getElementsByTagName('div');
  for (const el of candidates) {
    if (classes.every((c) => el.classList.contains(c))) return el;
  }
  return null;
};

const findVirtualTriggerIn = (root: ParentNode): HTMLElement | null => {
  const classes: string[] = styles.virtualTrigger.split(' ').filter((c) => c.length > 0);
  const candidates = root.querySelectorAll('div');
  for (const el of candidates) {
    if (classes.every((c) => el.classList.contains(c))) return el as HTMLElement;
  }
  return null;
};

describe('ContextMenu', () => {
  describe('rendering', () => {
    it('does not render a dialog when position is null', () => {
      render(
        <ContextMenu position={null} onClose={vi.fn<() => void>()}>
          <span>child</span>
        </ContextMenu>,
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('renders a dialog when position is provided', () => {
      render(
        <ContextMenu position={{ x: 100, y: 200 }} onClose={vi.fn<() => void>()}>
          <span>child</span>
        </ContextMenu>,
      );
      expect(screen.getByRole('dialog', { name: 'Context menu' })).toBeTruthy();
    });

    it('renders children inside the dialog', () => {
      render(
        <ContextMenu position={{ x: 0, y: 0 }} onClose={vi.fn<() => void>()}>
          <span>menu content</span>
        </ContextMenu>,
      );
      expect(screen.getByText('menu content')).toBeTruthy();
    });

    it('sets --ctx-top and --ctx-left CSS variables on the virtual trigger when position is provided', () => {
      render(
        <ContextMenu position={{ x: 42, y: 84 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const trigger = findVirtualTrigger();
      expect(trigger).not.toBeNull();
      const triggerEl = trigger as HTMLElement;
      expect(triggerEl.style.getPropertyValue('--ctx-left')).toBe('42px');
      expect(triggerEl.style.getPropertyValue('--ctx-top')).toBe('84px');
    });

    it('does not mount the virtual trigger when position is null', () => {
      render(
        <ContextMenu position={null} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      expect(findVirtualTrigger()).toBeNull();
    });

    it('portals the virtual trigger outside the render root to escape transform ancestors', () => {
      const { container } = render(
        <ContextMenu position={{ x: 10, y: 20 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      expect(findVirtualTriggerIn(container)).toBeNull();
      const trigger = findVirtualTrigger();
      expect(trigger).not.toBeNull();
      if (trigger === null) return;
      expect((trigger as HTMLElement).style.getPropertyValue('--ctx-left')).toBe('10px');
      expect((trigger as HTMLElement).style.getPropertyValue('--ctx-top')).toBe('20px');
    });
  });

  describe('interactions', () => {
    it('calls onClose when Escape key is pressed', () => {
      const handleClose = vi.fn<() => void>();
      render(
        <ContextMenu position={{ x: 0, y: 0 }} onClose={handleClose}>
          <span>content</span>
        </ContextMenu>,
      );
      const dialog = screen.getByRole('dialog', { name: 'Context menu' });
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(handleClose).toHaveBeenCalled();
    });

    it('does not call onClose when dialog content is clicked', () => {
      const handleClose = vi.fn<() => void>();
      render(
        <ContextMenu position={{ x: 0, y: 0 }} onClose={handleClose}>
          <span>content</span>
        </ContextMenu>,
      );
      fireEvent.click(screen.getByText('content'));
      expect(handleClose).not.toHaveBeenCalled();
    });
  });

  describe('state transitions', () => {
    it('hides dialog after position changes from value to null', () => {
      const { rerender } = render(
        <ContextMenu position={{ x: 10, y: 20 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      expect(screen.getByRole('dialog', { name: 'Context menu' })).toBeTruthy();

      rerender(
        <ContextMenu position={null} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('renders dialog when position changes from null to value', () => {
      const { rerender } = render(
        <ContextMenu position={null} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      expect(screen.queryByRole('dialog')).toBeNull();

      rerender(
        <ContextMenu position={{ x: 50, y: 60 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      expect(screen.getByRole('dialog', { name: 'Context menu' })).toBeTruthy();
    });

    it('remounts dialog when position changes to a new value while open', () => {
      const { rerender } = render(
        <ContextMenu position={{ x: 10, y: 20 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const firstDialog = screen.getByRole('dialog', { name: 'Context menu' });

      rerender(
        <ContextMenu position={{ x: 300, y: 400 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const secondDialog = screen.getByRole('dialog', { name: 'Context menu' });

      // 同じ node ではなく別インスタンスになっている (key による remount の証跡)
      expect(secondDialog).not.toBe(firstDialog);
    });

    it('resets triggerRef by remounting the body when position changes', () => {
      const { rerender } = render(
        <ContextMenu position={{ x: 50, y: 60 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const firstTrigger = findVirtualTrigger();
      expect(firstTrigger).not.toBeNull();

      rerender(
        <ContextMenu position={{ x: 300, y: 400 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const secondTrigger = findVirtualTrigger();
      expect(secondTrigger).not.toBeNull();
      if (firstTrigger === null || secondTrigger === null) return;

      // key ベース remount により、2 つ目の trigger は別の DOM ノード
      expect(secondTrigger).not.toBe(firstTrigger);
      expect(secondTrigger.style.getPropertyValue('--ctx-left')).toBe('300px');
      expect(secondTrigger.style.getPropertyValue('--ctx-top')).toBe('400px');
    });

    it('updates virtual trigger CSS variables when position changes while open', () => {
      const { rerender } = render(
        <ContextMenu position={{ x: 10, y: 20 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const initialTrigger = findVirtualTrigger();
      expect(initialTrigger).not.toBeNull();
      if (initialTrigger === null) return;
      expect((initialTrigger as HTMLElement).style.getPropertyValue('--ctx-left')).toBe('10px');
      expect((initialTrigger as HTMLElement).style.getPropertyValue('--ctx-top')).toBe('20px');

      rerender(
        <ContextMenu position={{ x: 300, y: 400 }} onClose={vi.fn<() => void>()}>
          <span>content</span>
        </ContextMenu>,
      );
      const updatedTrigger = findVirtualTrigger();
      expect(updatedTrigger).not.toBeNull();
      if (updatedTrigger === null) return;
      expect((updatedTrigger as HTMLElement).style.getPropertyValue('--ctx-left')).toBe('300px');
      expect((updatedTrigger as HTMLElement).style.getPropertyValue('--ctx-top')).toBe('400px');
    });
  });
});

describe('ContextMenuItem', () => {
  describe('rendering', () => {
    it('renders a button with role menuitem', () => {
      render(<ContextMenuItem label="Delete" onAction={vi.fn<() => void>()} />);
      expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
    });

    it('renders the label text', () => {
      render(<ContextMenuItem label="Rename" onAction={vi.fn<() => void>()} />);
      expect(screen.getByText('Rename')).toBeTruthy();
    });

    it('renders as a button element', () => {
      render(<ContextMenuItem label="Submit" onAction={vi.fn<() => void>()} />);
      const el = screen.getByRole('menuitem', { name: 'Submit' });
      expect(el.tagName.toLowerCase()).toBe('button');
    });
  });

  describe('danger prop', () => {
    it('does not set data-danger attribute when danger is omitted', () => {
      render(<ContextMenuItem label="Action" onAction={vi.fn<() => void>()} />);
      const button = screen.getByRole('menuitem', { name: 'Action' });
      expect(button.getAttribute('data-danger')).toBeNull();
    });

    it('sets data-danger attribute to "true" when danger is true', () => {
      render(<ContextMenuItem label="Delete" danger onAction={vi.fn<() => void>()} />);
      const button = screen.getByRole('menuitem', { name: 'Delete' });
      expect(button.getAttribute('data-danger')).not.toBeNull();
    });

    it('does not set data-danger attribute when danger is false', () => {
      render(<ContextMenuItem label="Action" danger={false} onAction={vi.fn<() => void>()} />);
      const button = screen.getByRole('menuitem', { name: 'Action' });
      expect(button.getAttribute('data-danger')).toBeNull();
    });
  });

  describe('interactions', () => {
    it('calls onAction when clicked', () => {
      const handleAction = vi.fn<() => void>();
      render(<ContextMenuItem label="Click me" onAction={handleAction} />);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Click me' }));
      expect(handleAction).toHaveBeenCalledOnce();
    });

    it('calls onAction exactly once per click and tracks multiple clicks', () => {
      const handleAction = vi.fn<() => void>();
      render(<ContextMenuItem label="Action" onAction={handleAction} />);
      const button = screen.getByRole('menuitem', { name: 'Action' });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(handleAction).toHaveBeenCalledTimes(2);
    });
  });

  describe('accessibility', () => {
    it('has an accessible name matching the label', () => {
      render(<ContextMenuItem label="Save" onAction={vi.fn<() => void>()} />);
      expect(screen.getByRole('menuitem', { name: 'Save' })).toBeTruthy();
    });
  });
});
