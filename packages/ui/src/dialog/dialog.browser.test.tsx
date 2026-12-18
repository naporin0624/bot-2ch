import { describe, it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { Dialog, DialogButton } from './index';
import '../_test/styles.css';

const renderDialog = async (isDisabled: boolean, onConfirm = vi.fn<() => void>(), onClose = vi.fn<() => void>()) => {
  await render(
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
    </Dialog>,
  );
};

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

  it('disables the confirm button and dims it', async () => {
    const onConfirm = vi.fn<() => void>();
    await renderDialog(true, onConfirm);
    const confirm = page.getByRole('button', { name: 'OK' });
    await expect.element(confirm).toBeDisabled();
    const cancel = getComputedStyle(page.getByRole('button', { name: 'Cancel' }).element()).backgroundColor;
    expect(getComputedStyle(confirm.element()).backgroundColor).not.toBe(cancel);
  });
});
