import { useEffect, useId, useRef, useState } from 'react';
import type { VaultAccessInfo, VaultEntrySummary, VaultValue } from '@oide/protocol';
import { Icon } from '@oide/ui';
import { oide } from '../../lib/bridge';
import { asPerson } from '../../stores/vault';
import { copySecret } from './clipboard';
import { hasValue, NO_VALUE, problemFrom, valueOf, valueProblem } from './draft';
import { ValueFields } from './fields';
import { noPassphrase, useVaultForm } from './form';
import { FormDialog } from './FormDialog';
import { endItToo, FormProblem, KINDS } from './parts';
import { PassphraseField } from './PassphraseField';
import { whoHas } from './useEntries';

/** What the person can do with an entry in a dialog. Editing is in the panel (EditForm.tsx). */
export type EntryDialogId = 'show' | 'copy' | 'replace' | 'remove';

const FORM = 'flex flex-col gap-3.5';

/** What goes on the clipboard: of a login the password, since its user name can be read with Show. */
function textOf(value: VaultValue): string {
  switch (value.kind) {
    case 'token':
      return value.token;
    case 'login':
      return value.password;
    case 'ssh-key':
      return value.privateKey;
    case 'file':
      return value.content;
  }
}

/** Show and Copy: each takes the passphrase, every time. */
export function RevealDialog({ entry, how, onClose, onShow }: { entry: VaultEntrySummary; how: 'show' | 'copy'; onClose: () => void; onShow: (value: VaultValue) => void }) {
  const id = useId();
  const [passphrase, setPassphrase] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  /** The window lost the focus while main checked the passphrase: nobody may be looking any more. */
  const left = useRef(false);
  useEffect(() => {
    const onBlur = () => void (left.current = true);
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);
  const form = useVaultForm({
    fields: { passphrase: ref },
    secret: 'passphrase',
    check: () => noPassphrase(passphrase),
    send: async () => {
      left.current = false;
      const value = oide.invoke('vault.reveal', { id: entry.id, how, passphrase });
      if (how === 'copy') await copySecret(value.then(textOf));
      else {
        const shown = await value;
        if (left.current) throw new Error('This window lost the focus, so the value was not shown. Try again.');
        onShow(shown);
      }
      setPassphrase('');
      onClose();
    },
  });
  const verb = how === 'show' ? 'Show' : 'Copy';
  const what = how === 'copy' && entry.kind === 'login' ? 'It copies the password, not the user name. ' : '';
  return (
    <FormDialog onClose={onClose} title={`${verb} ${entry.name}?`} description={`${what}This is written to the log.`} submit={verb} formId={id} busy={form.busy}>
      <form id={id} onSubmit={form.submit} className={FORM}>
        <PassphraseField ref={ref} value={passphrase} onChange={form.typing(setPassphrase)} readOnly={form.busy} error={form.errorAt('passphrase')} />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

const OLD_GOES = { token: 'The old value is', login: 'The old ones are', 'ssh-key': 'The old key is', file: 'The old text is' } as const;

/** `onReplaced`: `made` when oIDE made the new SSH key, whose public half the person then needs. */
export function ReplaceDialog({ entry, onClose, onReplaced }: { entry: VaultEntrySummary; onClose: () => void; onReplaced: (entry: VaultEntrySummary, made: boolean) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(NO_VALUE);
  const valueRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const { kind } = entry;
  const form = useVaultForm({
    fields: { value: valueRef, username: usernameRef, password: passwordRef, form: submitRef },
    check: () => valueProblem(kind, draft),
    problemFor: (code, text) => problemFrom(code, text, kind, { value: draft }),
    send: async () => {
      const value = valueOf(kind, draft);
      const replaced = await asPerson(() => (value ? oide.invoke('vault.replaceValue', { id: entry.id, value }) : oide.invoke('vault.replaceSshKey', { id: entry.id })));
      setDraft(NO_VALUE);
      onReplaced(replaced, !value);
    },
  });
  return (
    <FormDialog
      onClose={onClose}
      title={`Replace ${entry.name}`}
      description={`Access stays as it is. Agents with access use the new ${kind === 'token' ? 'value' : KINDS[kind].noun} from their next request.`}
      submit="Replace"
      submitRef={submitRef}
      formId={id}
      busy={form.busy}
      // A click beside it would lose what was pasted.
      dismissOnScrim={!hasValue(draft)}
    >
      <form id={id} onSubmit={form.submit} noValidate autoComplete="off" className={FORM}>
        <ValueFields
          kind={kind}
          draft={draft}
          set={(part) => setDraft((d) => ({ ...d, ...part }))}
          form={form}
          oldGoes={`${OLD_GOES[kind]} deleted from the vault. ${endItToo(entry)}.`}
          valueRef={valueRef}
          usernameRef={usernameRef}
          passwordRef={passwordRef}
        />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

export function RemoveDialog({ entry, access, onClose, onRemoved }: { entry: VaultEntrySummary; access: readonly VaultAccessInfo[]; onClose: () => void; onRemoved: () => void }) {
  const id = useId();
  const submitRef = useRef<HTMLButtonElement>(null);
  const form = useVaultForm({
    fields: { form: submitRef },
    check: () => undefined,
    send: async () => {
      await asPerson(() => oide.invoke('vault.removeEntry', { id: entry.id }));
      onRemoved();
    },
  });
  const has = whoHas(access);
  const loses = has ? `${has.who} ${has.many ? 'lose' : 'loses'} access at once.` : 'Nobody has access to it.';
  return (
    <FormDialog onClose={onClose} width={440} title={`Remove ${entry.name}?`} description={`${loses} The log is kept.`} submit="Remove entry" danger submitRef={submitRef} formId={id} busy={form.busy}>
      <form id={id} onSubmit={form.submit} className={FORM}>
        <div className="flex gap-2.5 items-start text-[12.5px] leading-[1.45] text-ink-2">
          <Icon name="warning" size={16} className="text-warn shrink-0 mt-px" />
          <span>
            Older backups of oIDE’s database may still hold the encrypted {KINDS[entry.kind].noun}. {endItToo(entry)}, so it stops working everywhere.
          </span>
        </div>
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}
