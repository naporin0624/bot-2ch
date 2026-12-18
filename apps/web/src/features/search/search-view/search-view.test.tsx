// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchForm } from './index';

afterEach(cleanup);

describe('SearchForm', () => {
  it('names the search box once, by its visible label', () => {
    render(<SearchForm query="" onSearch={vi.fn<(query: string) => void>()} />);

    expect(screen.getByRole('searchbox', { name: 'Keywords' })).toBeTruthy();
  });
});
