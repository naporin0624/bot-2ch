import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { ToggleField } from './index';
import '../_test/styles.css';

describe('ToggleField', () => {
  it('checkbox change calls onChange', async () => {
    const spy = vi.fn<(checked: boolean) => void>();
    await render(<ToggleField label="反転" checked={false} modified={false} onReset={vi.fn<() => void>()} onChange={spy} />);

    await page.getByRole('checkbox', { name: '反転' }).click();
    expect(spy).toHaveBeenCalledWith(true);
  });
});
