import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { Dialog, DialogButton } from './index';
import '../_test/styles.css';

const dialog = (isDisabled: boolean, onConfirm = vi.fn<() => void>(), onClose = vi.fn<() => void>()): React.JSX.Element => (
  <Dialog
    isOpen
    title="Delete"
    onClose={onClose}
    actions={
      <>
        <DialogButton variant="cancel" onPress={onClose}>
          Cancel
        </DialogButton>
        <DialogButton variant="confirm" onPress={onConfirm} isDisabled={isDisabled}>
          OK
        </DialogButton>
      </>
    }
  >
    <p>body</p>
  </Dialog>
);

const renderDialog = async (isDisabled: boolean, onConfirm = vi.fn<() => void>(), onClose = vi.fn<() => void>()) => render(dialog(isDisabled, onConfirm, onClose));

describe('Dialog', () => {
  it('is a dialog named by its title', async () => {
    await renderDialog(false);
    await expect.element(page.getByRole('dialog', { name: 'Delete' })).toBeInTheDocument();
  });

  it('renders the actions and fires their handlers', async () => {
    const onConfirm = vi.fn<() => void>();
    const onClose = vi.fn<() => void>();
    await renderDialog(false, onConfirm, onClose);
    await page.getByRole('button', { name: 'OK' }).click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  // The pointer rests on Cancel (where the previous test clicked), so the comparison must not depend on hover.
  it('disables the confirm button and dims it', async () => {
    const screen = await renderDialog(false);
    await page.getByRole('button', { name: 'Cancel' }).hover();
    const confirm = page.getByRole('button', { name: 'OK' });
    const enabled = getComputedStyle(confirm.element()).backgroundColor;
    await screen.rerender(dialog(true));
    await expect.element(confirm).toBeDisabled();
    expect(getComputedStyle(confirm.element()).backgroundColor).not.toBe(enabled);
  });
});
