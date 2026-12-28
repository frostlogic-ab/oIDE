import { useRef, useState, type ReactNode } from 'react';
import { type TextFieldProps } from '@oide/ui';
import { openVaultDialog, unlockVault } from '../../stores/vault';
import { FormProblem } from './parts';
import { PassphraseField } from './PassphraseField';
import { useVaultForm } from './form';

/** The passphrase and the way out for who forgot it: on the locked screen and in the dialog other screens open. */
export function UnlockForm({
  id,
  header,
  className,
  trailing,
  onBusy,
  ...field
}: {
  id: string;
  header?: ReactNode;
  className: string;
  /** What is beside the field, given whether the passphrase is being checked. */
  trailing?: (busy: boolean) => ReactNode;
  onBusy?: (busy: boolean) => void;
} & Pick<TextFieldProps, 'hint' | 'surface' | 'autoFocus'>) {
  const [passphrase, setPassphrase] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { passphrase: ref },
    secret: 'passphrase',
    check: () => (passphrase ? undefined : { at: 'passphrase', text: 'Enter the passphrase.' }),
    send: async () => {
      onBusy?.(true);
      try {
        await unlockVault(passphrase);
        setPassphrase('');
      } finally {
        onBusy?.(false);
      }
    },
  });
  return (
    <form id={id} onSubmit={form.submit} className={className}>
      {header}
      <PassphraseField ref={ref} value={passphrase} onChange={setPassphrase} readOnly={form.busy} error={form.errorAt('passphrase')} trailing={trailing?.(form.busy)} {...field} />
      <FormProblem text={form.errorAt('form')} />
      <div>
        <button type="button" className="border-0 bg-transparent p-0 text-link hover:text-link-hover hover:underline text-[12.5px] touch:min-h-11" onClick={() => openVaultDialog('recover')}>
          Forgot it? Use the recovery code
        </button>
      </div>
    </form>
  );
}
