// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorFallback } from './index';

afterEach(cleanup);

describe('ErrorFallback', () => {
  it('shows message and stack of an Error', () => {
    const error = new Error('boom');
    render(<ErrorFallback error={error} resetErrorBoundary={vi.fn<() => void>()} />);
    const detail = screen.getByText(/boom/).textContent ?? '';
    expect(detail).toContain('boom');
    expect(detail).toContain(error.stack ?? '');
  });

  it('serializes a non-Error as JSON', () => {
    render(<ErrorFallback error={{ code: 42 }} resetErrorBoundary={vi.fn<() => void>()} />);
    expect(screen.getByText(/"code": 42/)).toBeTruthy();
  });

  it('Retry calls resetErrorBoundary', () => {
    const reset = vi.fn<() => void>();
    render(<ErrorFallback error="x" resetErrorBoundary={reset} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reset).toHaveBeenCalledOnce();
  });
});
