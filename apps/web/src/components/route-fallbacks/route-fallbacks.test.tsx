// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotFound, RouteError } from './index';

afterEach(cleanup);

describe('route fallbacks', () => {
  it('says the page was not found, in Japanese, with a way back', () => {
    render(<NotFound />);
    expect(screen.getByRole('heading', { level: 1, name: 'ページが見つかりません' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '板の一覧へ戻る' }).getAttribute('href')).toBe('/');
  });

  it('offers a retry that resets the route', () => {
    const reset = vi.fn<() => void>();
    render(<RouteError error={new Error('x')} reset={reset} />);
    expect(screen.getByRole('heading', { level: 1, name: '読み込めませんでした' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }));
    expect(reset).toHaveBeenCalledOnce();
  });
});
