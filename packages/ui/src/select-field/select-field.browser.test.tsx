import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { tokenColor } from '../_test/token-color';
import { SelectField } from './index';
import * as styles from './styles.css';
import '../_test/styles.css';

const OPTIONS = [
  { id: '0', label: '加算' },
  { id: '1', label: '乗算' },
];

describe('SelectField', () => {
  it('opens and picks an option', async () => {
    const spy = vi.fn<(id: string) => void>();
    await render(<SelectField label="モード" selectedKey="0" options={OPTIONS} modified={false} onReset={vi.fn<() => void>()} onChange={spy} />);

    const trigger = page.getByRole('button');
    await expect.element(trigger).toMatchTextContent('加算');

    await trigger.click();
    await page.getByRole('option', { name: '乗算' }).click();
    expect(spy).toHaveBeenCalledWith('1');
  });

  // RAC's Select passes `isPressed: isOpen` to the trigger, so data-pressed stays on while open and hovered.
  it('shows the pressed fill on a trigger that is hovered and pressed', async () => {
    await render(
      <button type="button" className={styles.trigger} data-hovered data-pressed>
        モード
      </button>,
    );
    const trigger = page.getByRole('button', { name: 'モード' });

    expect(getComputedStyle(trigger.element()).backgroundColor).toBe(tokenColor('--colors-bg-subtle'));
  });
});
