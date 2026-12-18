import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { NumberField } from './index';
import '../_test/styles.css';

describe('NumberField', () => {
  it('ignores NaN input', async () => {
    const spy = vi.fn<(value: number) => void>();
    await render(<NumberField label="数" value={4} min={1} max={16} step={1} modified={false} onReset={vi.fn<() => void>()} onChange={spy} />);

    const input = page.getByRole('spinbutton');
    await input.fill('');
    expect(spy).not.toHaveBeenCalled();

    await input.fill('8');
    expect(spy).toHaveBeenLastCalledWith(8);
  });
});
