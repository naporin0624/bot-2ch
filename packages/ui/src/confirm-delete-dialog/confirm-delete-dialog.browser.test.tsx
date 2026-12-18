import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page, userEvent } from 'vitest/browser';
import { ConfirmDeleteDialog } from './index';
import type { ConfirmDeleteDialogProps } from './index';
import '../_test/styles.css';

type HarnessProps = Partial<Pick<ConfirmDeleteDialogProps, 'isPending' | 'errorMessage' | 'isSubmitDisabled'>> & {
  readonly onSubmit?: () => void;
  readonly onOpenChange?: (isOpen: boolean) => void;
  readonly initiallyOpen?: boolean;
};

/** The dialog is controlled; the app's automaton holds this state. */
const Harness = ({ onSubmit = () => undefined, onOpenChange = () => undefined, initiallyOpen = false, isPending = false, errorMessage, isSubmitDisabled = false }: HarnessProps) => {
  const [isOpen, setOpen] = useState(initiallyOpen);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const change = (next: boolean) => {
    onOpenChange(next);
    if (!isPending) setOpen(next);
  };
  return (
    <ConfirmDeleteDialog
      triggerLabel="板を削除"
      title="板「ニュース」を削除"
      description="スレッドもすべて消えます。元に戻せません。"
      isOpen={isOpen}
      onOpenChange={change}
      reasonLabel="理由"
      reason={reason}
      onReasonChange={setReason}
      reasonMaxLength={500}
      confirmText="news"
      confirmLabel="確認のため板の ID「news」を入力"
      typed={typed}
      onTypedChange={setTyped}
      submitLabel="削除する"
      cancelLabel="やめる"
      isSubmitDisabled={isSubmitDisabled}
      isPending={isPending}
      errorMessage={errorMessage}
      onSubmit={onSubmit}
    />
  );
};

// An irreversible confirmation: react-aria's docs recommend alertdialog for it.
const dialog = () => page.getByRole('alertdialog', { name: '板「ニュース」を削除' });
const submit = () => page.getByRole('button', { name: '削除する' });
const trigger = () => page.getByRole('button', { name: '板を削除' });
const inDialog = () => dialog().element().contains(document.activeElement);

describe('ConfirmDeleteDialog', () => {
  it('opens a modal dialog named by its title from the trigger, with labelled fields', async () => {
    await render(<Harness />);
    await trigger().click();

    await expect.element(dialog()).toBeVisible();
    await expect.element(page.getByRole('textbox', { name: '理由' })).toBeVisible();
    await expect.element(page.getByRole('textbox', { name: '確認のため板の ID「news」を入力' })).toBeVisible();
    await expect.element(page.getByText('元に戻せません。')).toBeVisible();
  });

  it('puts focus in the reason field when it opens', async () => {
    await render(<Harness />);
    await trigger().click();

    await expect.poll(() => document.activeElement).toBe(page.getByRole('textbox', { name: '理由' }).element());
  });

  it('keeps the delete button disabled until the slug typed matches exactly', async () => {
    const onSubmit = vi.fn<() => void>();
    await render(<Harness initiallyOpen onSubmit={onSubmit} />);

    await page.getByRole('textbox', { name: '理由' }).fill('spam');
    await expect.element(submit()).toBeDisabled();
    await page.getByRole('textbox', { name: /確認のため/ }).fill('new');
    await expect.element(submit()).toBeDisabled();
    await page.getByRole('textbox', { name: /確認のため/ }).fill('News');
    await expect.element(submit()).toBeDisabled();
    await page.getByRole('textbox', { name: /確認のため/ }).fill('news');
    await expect.element(submit()).toBeEnabled();

    await submit().click();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('stays disabled while the app says the input is not ready (an empty reason)', async () => {
    await render(<Harness initiallyOpen isSubmitDisabled />);

    await page.getByRole('textbox', { name: /確認のため/ }).fill('news');

    await expect.element(submit()).toBeDisabled();
  });

  it('submits with Enter in the slug field once it matches', async () => {
    const onSubmit = vi.fn<() => void>();
    await render(<Harness initiallyOpen onSubmit={onSubmit} />);

    await page.getByRole('textbox', { name: '理由' }).fill('spam');
    await page.getByRole('textbox', { name: /確認のため/ }).fill('news');
    await userEvent.keyboard('{Enter}');

    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('does not submit with Enter before the slug matches', async () => {
    const onSubmit = vi.fn<() => void>();
    await render(<Harness initiallyOpen onSubmit={onSubmit} />);

    await page.getByRole('textbox', { name: '理由' }).fill('spam');
    await page.getByRole('textbox', { name: /確認のため/ }).fill('ne');
    await userEvent.keyboard('{Enter}');

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('keeps Tab inside the dialog', async () => {
    await render(<Harness />);
    await trigger().click();
    await expect.poll(inDialog).toBe(true);

    for (let i = 0; i < 6; i += 1) {
      await userEvent.tab();
      expect(inDialog()).toBe(true);
    }
  });

  it('closes on Escape and gives focus back to the trigger', async () => {
    const onOpenChange = vi.fn<(isOpen: boolean) => void>();
    await render(<Harness onOpenChange={onOpenChange} />);
    await trigger().click();
    await expect.poll(inDialog).toBe(true);

    await userEvent.keyboard('{Escape}');

    await expect.element(dialog()).not.toBeInTheDocument();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await expect.poll(() => document.activeElement).toBe(trigger().element());
  });

  it('closes from the cancel button', async () => {
    const onOpenChange = vi.fn<(isOpen: boolean) => void>();
    await render(<Harness initiallyOpen onOpenChange={onOpenChange} />);

    await page.getByRole('button', { name: 'やめる' }).click();

    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    await expect.element(dialog()).not.toBeInTheDocument();
  });

  it('cannot be dismissed or resubmitted while the request runs', async () => {
    const onOpenChange = vi.fn<(isOpen: boolean) => void>();
    await render(<Harness initiallyOpen isPending onOpenChange={onOpenChange} />);
    await expect.poll(inDialog).toBe(true);

    await userEvent.keyboard('{Escape}');

    await expect.element(dialog()).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalled();
    await expect.element(submit()).toBeDisabled();
    await expect.element(page.getByRole('button', { name: 'やめる' })).toBeDisabled();
  });

  it('announces a failure as an alert inside the dialog', async () => {
    await render(<Harness initiallyOpen errorMessage="削除できませんでした。もう一度試してください。" />);

    await expect.element(page.getByRole('alert')).toHaveTextContent('削除できませんでした。もう一度試してください。');
  });
});
