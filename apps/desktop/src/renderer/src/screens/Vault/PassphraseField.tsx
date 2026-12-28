import { forwardRef, type ReactNode } from 'react';
import { TextField, type TextFieldProps } from '@oide/ui';

/** An error a screen reader reads out when it comes: `role="alert"` beside the field's own `aria-invalid` and link. */
export const alertText = (text: string | undefined): ReactNode => text && <span role="alert">{text}</span>;

export interface PassphraseFieldProps extends Pick<TextFieldProps, 'hint' | 'trailing' | 'surface' | 'autoFocus' | 'readOnly'> {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | undefined;
}

/** The one field for the Vault's passphrase. The text lives with the form that shows the field, and goes when that does. */
export const PassphraseField = forwardRef<HTMLInputElement, PassphraseFieldProps>(function PassphraseField({ label = 'Passphrase', onChange, error, ...rest }, ref) {
  return (
    <TextField
      ref={ref}
      type="password"
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      label={label}
      error={alertText(error)}
      onChange={(e) => onChange(e.target.value)}
      {...rest}
    />
  );
});
