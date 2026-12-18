import { memo, useCallback } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Button, Dialog, DialogTrigger, Form, Heading, Input, Label, Modal, ModalOverlay, Text, TextArea, TextField } from 'react-aria-components';
import * as styles from './styles.css';

export type ConfirmDeleteDialogProps = {
  readonly triggerLabel: string;
  readonly title: string;
  readonly description: ReactNode;
  /** Controlled: the app's automaton decides whether the dialog is open. */
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly reasonLabel: string;
  readonly reason: string;
  readonly onReasonChange: (reason: string) => void;
  readonly reasonMaxLength: number;
  /** What the admin must type to confirm (the board's slug); the delete button stays disabled until it matches. */
  readonly confirmText: string;
  readonly confirmLabel: string;
  readonly typed: string;
  readonly onTypedChange: (typed: string) => void;
  readonly submitLabel: string;
  readonly cancelLabel: string;
  /** The app's own check (e.g. a reason within its bounds), on top of the typed text matching. */
  readonly isSubmitDisabled: boolean;
  /** The request is out: nothing can be changed, submitted or dismissed. */
  readonly isPending: boolean;
  readonly errorMessage?: string;
  readonly onSubmit: () => void;
};

type FieldsProps = Omit<ConfirmDeleteDialogProps, 'triggerLabel' | 'isOpen' | 'onOpenChange'> & { readonly onCancel: () => void };

/** The dialog's form: a reason, the target typed out, and the two actions. */
const Fields = (props: FieldsProps) => {
  const { title, description, reasonLabel, reason, onReasonChange, reasonMaxLength, confirmText, confirmLabel, typed, onTypedChange } = props;
  const { submitLabel, cancelLabel, isSubmitDisabled, isPending, errorMessage, onSubmit, onCancel } = props;
  const blocked = isSubmitDisabled || isPending || typed !== confirmText;
  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!blocked) onSubmit();
    },
    [blocked, onSubmit],
  );
  return (
    <Form className={styles.form} onSubmit={handleSubmit}>
      <Heading slot="title" className={styles.title}>
        {title}
      </Heading>
      <p className={styles.description}>{description}</p>
      {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- a modal dialog moves focus to its first field when it opens (WAI-ARIA APG dialog) */}
      <TextField className={styles.field} value={reason} onChange={onReasonChange} maxLength={reasonMaxLength} isRequired isDisabled={isPending} autoFocus>
        <Label className={styles.label}>{reasonLabel}</Label>
        <TextArea className={styles.textArea} rows={3} />
      </TextField>
      <TextField className={styles.field} value={typed} onChange={onTypedChange} isRequired isDisabled={isPending} autoComplete="off" spellCheck="false">
        <Label className={styles.label}>{confirmLabel}</Label>
        <Input className={styles.input} />
        <Text slot="description" className={styles.hint}>
          {confirmText}
        </Text>
      </TextField>
      {errorMessage === undefined ? null : (
        <p role="alert" className={styles.error}>
          {errorMessage}
        </p>
      )}
      <div className={styles.actions}>
        <Button className={styles.cancel} onPress={onCancel} isDisabled={isPending}>
          {cancelLabel}
        </Button>
        <Button type="submit" className={styles.submit} isDisabled={blocked} isPending={isPending}>
          {submitLabel}
        </Button>
      </div>
    </Form>
  );
};

/** A destructive action behind a modal that asks for a reason and the target's name typed out. */
export const ConfirmDeleteDialog = memo(({ triggerLabel, isOpen, onOpenChange, ...fields }: ConfirmDeleteDialogProps) => {
  const handleCancel = useCallback(() => onOpenChange(false), [onOpenChange]);
  return (
    <DialogTrigger isOpen={isOpen} onOpenChange={onOpenChange}>
      <Button className={styles.trigger}>{triggerLabel}</Button>
      <ModalOverlay className={styles.overlay} isDismissable={!fields.isPending} isKeyboardDismissDisabled={fields.isPending}>
        <Modal className={styles.modal}>
          <Dialog role="alertdialog" className={styles.root}>
            <Fields {...fields} onCancel={handleCancel} />
          </Dialog>
        </Modal>
      </ModalOverlay>
    </DialogTrigger>
  );
});

ConfirmDeleteDialog.displayName = 'ConfirmDeleteDialog';
