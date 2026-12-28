import type { ReactNode, Ref } from 'react';
import { Button, Dialog } from '@oide/ui';

/**
 * `busy`: the dialog stays until main has answered, since the answer may hold a recovery code that is given only once.
 * Its fields take no `autoFocus`: `Dialog` focuses the first one, and can then give the focus back to what had it before.
 */
export function FormDialog({
  title,
  description,
  submit,
  danger = false,
  submitRef,
  formId,
  busy,
  width = 400,
  dismissOnScrim,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  submit: string;
  danger?: boolean;
  submitRef?: Ref<HTMLButtonElement>;
  formId: string;
  busy: boolean;
  width?: number;
  dismissOnScrim?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const close = () => {
    if (!busy) onClose();
  };
  return (
    <Dialog
      open
      onClose={close}
      width={width}
      title={title}
      description={description}
      dismissOnScrim={dismissOnScrim}
      footer={
        <>
          <Button size={32} disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button ref={submitRef} size={32} variant={danger ? 'danger' : 'primary'} type="submit" form={formId} loading={busy}>
            {submit}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
