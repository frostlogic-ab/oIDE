import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { VAULT_PASSPHRASE_LIMITS, VaultNewPassphrase } from '@oide/protocol';
import { ipcErrorCode, ipcErrorMessage } from '../../lib/bridge';

export type VaultFieldName = 'passphrase' | 'again' | 'code' | 'name' | 'note' | 'value' | 'username' | 'password' | 'hosts' | 'commands' | 'confirm';

/** What stopped a form, at the field it is about; `form` when it is about none. */
export interface Problem {
  at: VaultFieldName | 'form';
  text: string;
}

/** `secret`: the field main checked. */
function problemOf(err: unknown, secret: VaultFieldName | 'form'): Problem {
  switch (ipcErrorCode(err)) {
    case 'wrong_passphrase':
      return { at: 'passphrase', text: 'That is not the passphrase. Try again.' };
    case 'wrong_code':
      return { at: 'code', text: 'That is not the recovery code. Try again.' };
    case 'wait':
      return { at: secret, text: ipcErrorMessage(err) };
    default:
      return { at: 'form', text: ipcErrorMessage(err) };
  }
}

export const noPassphrase = (passphrase: string): Problem | undefined => (passphrase ? undefined : { at: 'passphrase', text: 'Enter the passphrase.' });

/** The rules for a passphrase that is being chosen. Main checks the length again. */
export function newPassphraseProblem(passphrase: string, again: string): Problem | undefined {
  if (passphrase.length > VAULT_PASSPHRASE_LIMITS.max) return { at: 'passphrase', text: `Use at most ${VAULT_PASSPHRASE_LIMITS.max} characters.` };
  if (!VaultNewPassphrase.safeParse(passphrase).success) return { at: 'passphrase', text: `Use at least ${VAULT_PASSPHRASE_LIMITS.min} characters.` };
  if (passphrase !== again) return { at: 'again', text: 'This is not the same passphrase.' };
  return undefined;
}

export interface VaultForm {
  busy: boolean;
  errorAt(at: Problem['at']): string | undefined;
  /** For a field's `onChange`: what was wrong with the text before no longer holds. */
  typing<T = string>(set: (value: T) => void): (value: T) => void;
  submit(e: FormEvent): void;
}

/**
 * One form of the Vault. `check` finds what is wrong before anything is sent, `send` does it; it empties the fields when it
 * worked. After a problem the field it is about has the focus, with its text selected, so typing replaces it.
 */
export function useVaultForm({
  fields,
  secret = 'form',
  problemFor,
  check,
  send,
}: {
  /** `form`: what gets the focus after a problem that is about no field; without it, the `secret` field. */
  fields: Partial<Record<Problem['at'], RefObject<HTMLElement | null>>>;
  secret?: VaultFieldName | 'form';
  /** Where an error of this form's own command belongs, by its code. Undefined for one it does not know. */
  problemFor?: (code: string | undefined, text: string) => Problem | undefined;
  check: () => Problem | undefined;
  send: () => Promise<void>;
}): VaultForm {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);
  const known = useRef(fields);
  known.current = fields;
  useEffect(() => {
    if (!problem) return;
    const field = (known.current[problem.at] ?? known.current[secret])?.current;
    field?.focus();
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
    // The browser shows the field; the text under it may still be out of sight.
    document.getElementById(field?.getAttribute('aria-describedby') ?? '')?.scrollIntoView?.({ block: 'nearest' });
  }, [problem, secret]);

  const run = async () => {
    const wrong = check();
    // Gone first, so that the same text is read out again when it comes back.
    setProblem(undefined);
    if (wrong) {
      await Promise.resolve();
      return setProblem(wrong);
    }
    setBusy(true);
    try {
      await send();
    } catch (err) {
      if (live.current) setProblem(problemFor?.(ipcErrorCode(err), ipcErrorMessage(err)) ?? problemOf(err, secret));
    } finally {
      if (live.current) setBusy(false);
    }
  };
  return {
    busy,
    errorAt: (at) => (problem?.at === at ? problem.text : undefined),
    typing: (set) => (value) => {
      set(value);
      setProblem(undefined);
    },
    submit: (e) => {
      e.preventDefault();
      if (!busy) void run();
    },
  };
}
