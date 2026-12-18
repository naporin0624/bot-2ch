// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Disclosure } from './index';

describe('Disclosure', () => {
  describe('rendering', () => {
    it('exports the Disclosure component', () => {
      expect(Disclosure).toBeDefined();
      expect(typeof Disclosure).toBe('function');
    });

    it('renders the title text', () => {
      render(
        <Disclosure title="Settings" level={1}>
          <span>Content</span>
        </Disclosure>,
      );
      expect(screen.getByText('Settings')).toBeTruthy();
    });

    it('renders children content', () => {
      render(
        <Disclosure title="Info" level={1}>
          <p>Panel content</p>
        </Disclosure>,
      );
      expect(screen.getByText('Panel content')).toBeTruthy();
    });

    it('renders a trigger button', () => {
      render(
        <Disclosure title="Options" level={1}>
          <span>Content</span>
        </Disclosure>,
      );
      expect(screen.getByRole('button')).toBeTruthy();
    });
  });

  describe('defaultExpanded prop', () => {
    it('is expanded by default when defaultExpanded is omitted', () => {
      render(
        <Disclosure title="Section" level={1}>
          <span>Body text</span>
        </Disclosure>,
      );
      expect(screen.getByRole('group')).toBeTruthy();
    });

    it('is expanded when defaultExpanded is true', () => {
      render(
        <Disclosure title="Section" level={1} defaultExpanded={true}>
          <span>Body text</span>
        </Disclosure>,
      );
      expect(screen.getByRole('group')).toBeTruthy();
    });

    it('is collapsed when defaultExpanded is false', () => {
      render(
        <Disclosure title="Section" level={1} defaultExpanded={false}>
          <span>Body text</span>
        </Disclosure>,
      );
      expect(screen.queryByRole('group')).toBeNull();
    });
  });

  describe('interactions', () => {
    it('collapses when the trigger is clicked while expanded', () => {
      render(
        <Disclosure title="Toggle" level={1} defaultExpanded={true}>
          <span>Content</span>
        </Disclosure>,
      );

      expect(screen.getByRole('group')).toBeTruthy();

      act(() => {
        fireEvent.click(screen.getByRole('button'));
      });

      expect(screen.queryByRole('group')).toBeNull();
    });

    it('expands when the trigger is clicked while collapsed', () => {
      render(
        <Disclosure title="Toggle" level={1} defaultExpanded={false}>
          <span>Content</span>
        </Disclosure>,
      );

      expect(screen.queryByRole('group')).toBeNull();

      act(() => {
        fireEvent.click(screen.getByRole('button'));
      });

      expect(screen.getByRole('group')).toBeTruthy();
    });

    it('toggles back to expanded after two clicks', () => {
      render(
        <Disclosure title="Toggle" level={1} defaultExpanded={true}>
          <span>Content</span>
        </Disclosure>,
      );

      const button = screen.getByRole('button');

      act(() => {
        fireEvent.click(button);
      });
      expect(screen.queryByRole('group')).toBeNull();

      act(() => {
        fireEvent.click(button);
      });
      expect(screen.getByRole('group')).toBeTruthy();
    });
  });

  describe('controlled', () => {
    it('follows isExpanded and reports a trigger press without toggling itself', () => {
      const onExpandedChange = vi.fn<(isExpanded: boolean) => void>();
      render(
        <Disclosure title="Controlled" level={1} isExpanded={false} onExpandedChange={onExpandedChange}>
          <span>Content</span>
        </Disclosure>,
      );

      expect(screen.queryByRole('group')).toBeNull();

      act(() => {
        fireEvent.click(screen.getByRole('button'));
      });

      expect(onExpandedChange).toHaveBeenCalledWith(true);
      expect(screen.queryByRole('group')).toBeNull();
    });
  });

  describe('accessibility', () => {
    it('trigger button label includes the title text', () => {
      render(
        <Disclosure title="Accessible Label" level={1}>
          <span>Content</span>
        </Disclosure>,
      );
      const button = screen.getByRole('button');
      expect(button.textContent).toContain('Accessible Label');
    });

    it('trigger button is focusable', () => {
      render(
        <Disclosure title="Focus Test" level={1}>
          <span>Content</span>
        </Disclosure>,
      );
      const button = screen.getByRole('button');
      act(() => {
        button.focus();
      });
      expect(document.activeElement).toBe(button);
    });
  });
});
