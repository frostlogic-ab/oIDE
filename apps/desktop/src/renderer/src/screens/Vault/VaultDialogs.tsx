import { useEffect, useId, useRef, useState } from 'react';
import { VAULT_REMOVE_WORD } from '@oide/protocol';
import { Button, Checkbox, Dialog, Icon, TextField } from '@oide/ui';
import { useVaultLocked } from '../../components/frame/VaultStatus';
import { closeVaultDialog, createVault, endConfirm, recoverVault, removeVault, replaceRecoveryCode, useVault } from '../../stores/vault';
import { oide } from '../../lib/bridge';
import { copyText } from '../Focus/actions';
import { useMcpTokens, useModelKeys } from '../Settings/modelKeys';
import { FormProblem, NEEDS_HTTPS, NEEDS_HTTPS_WHY } from './parts';
import { alertText, PassphraseField } from './PassphraseField';
import { FormDialog } from './FormDialog';
import { UnlockForm } from './UnlockForm';
import { atTime } from './time';
import { newPassphraseProblem, noPassphrase, useVaultForm } from './form';

const FORM = 'flex flex-col gap-3.5';

/**
 * The Vault's dialogs, once for the whole app (App.tsx): any screen opens one with `openVaultDialog`. A new recovery code
 * is kept only here, in this component's state, so it stays on screen whatever happens to the screen below it.
 */
export function VaultDialogs() {
  const confirm = useVault((s) => s.confirm !== null);
  return (
    <>
      <OpenDialog />
      {/* Over the form that waits for it. */}
      {confirm && <ConfirmTabDialog />}
    </>
  );
}

/** On a server: what the person is about to change needs the passphrase, once in each tab. */
function ConfirmTabDialog() {
  const id = useId();
  const [passphrase, setPassphrase] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { passphrase: ref },
    secret: 'passphrase',
    check: () => noPassphrase(passphrase),
    send: async () => {
      await oide.invoke('vault.confirmTab', { passphrase });
      endConfirm(true);
    },
  });
  return (
    <FormDialog onClose={() => endConfirm(false)} title="Confirm that it is you" description="oIDE runs on a server, so changing the vault needs your passphrase." submit="Continue" formId={id} busy={form.busy} width={440}>
      <form id={id} onSubmit={form.submit} className={FORM}>
        <PassphraseField ref={ref} value={passphrase} onChange={form.typing(setPassphrase)} readOnly={form.busy} error={form.errorAt('passphrase')} hint="This tab then does not ask again for 12 hours, or until you close it." />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

function OpenDialog() {
  const dialog = useVault((s) => s.dialog);
  const state = useVault((s) => s.status?.state);
  const insecure = useVault((s) => s.status?.refused === 'insecure');
  const [code, setCode] = useState<string>();

  // Unlocked or removed meanwhile, here or in another window: there is nothing left to unlock, or to remove.
  const over = (dialog === 'unlock' || dialog === 'recover' || dialog === 'remove') && state !== 'locked';
  useEffect(() => {
    if (over) closeVaultDialog();
  }, [over]);

  const showCode = (next: string) => {
    setCode(next);
    closeVaultDialog();
  };

  if (code) return <RecoveryCodeDialog code={code} onDone={() => setCode(undefined)} />;
  if (!dialog || over) return null;
  if (insecure) return <Dialog open onClose={closeVaultDialog} width={400} title={NEEDS_HTTPS} description={NEEDS_HTTPS_WHY} footer={<Button size={32} onClick={closeVaultDialog}>Close</Button>} />;
  if (dialog === 'create') return <CreateDialog onCode={showCode} />;
  if (dialog === 'replace') return <ReplaceCodeDialog onCode={showCode} />;
  if (dialog === 'recover') return <RecoverDialog />;
  if (dialog === 'remove') return <RemoveVaultDialog />;
  return <UnlockDialog />;
}

function UnlockDialog() {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const waiting = useVaultLocked();
  const runningSince = useVault((s) => s.status?.runningSince);
  const byHand = useVault((s) => s.lockedByHand);
  const why = [...(runningSince !== undefined && !byHand ? [`oIDE restarted ${atTime(runningSince)}.`] : []), ...(waiting ? [`${waiting === 1 ? '1 agent waits' : `${waiting} agents wait`} for the vault.`] : [])].join(' ');
  return (
    <FormDialog onClose={closeVaultDialog} title="Unlock the vault" {...(why && { description: why })} submit="Unlock" formId={id} busy={busy} width={440}>
      <UnlockForm id={id} className={FORM} onBusy={setBusy} hint="It then stays open until oIDE restarts again." />
    </FormDialog>
  );
}

function CreateDialog({ onCode }: { onCode: (code: string) => void }) {
  const id = useId();
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const passphraseRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { passphrase: passphraseRef, again: againRef },
    secret: 'passphrase',
    check: () => newPassphraseProblem(passphrase, again),
    send: async () => {
      try {
        onCode(await createVault(passphrase));
      } catch (err) {
        // It was made, by this very command or in another window, and its code did not come here.
        if (useVault.getState().status?.state === 'unlocked') throw new Error('There is a vault now, but its recovery code did not reach this window. Close this and choose Replace code.', { cause: err });
        throw err;
      }
      setPassphrase('');
      setAgain('');
    },
  });
  return (
    <FormDialog onClose={closeVaultDialog} title="Create the vault" description="You enter this passphrase after every restart of oIDE." submit="Continue" formId={id} busy={form.busy}>
      <form id={id} onSubmit={form.submit} className={FORM}>
        <PassphraseField
          ref={passphraseRef}
          value={passphrase}
          onChange={form.typing(setPassphrase)}
          readOnly={form.busy}
          error={form.errorAt('passphrase')}
          hint="Four or more random words are strong. A weak one can be guessed from a stolen disk."
        />
        <PassphraseField ref={againRef} label="Passphrase again" value={again} onChange={form.typing(setAgain)} readOnly={form.busy} error={form.errorAt('again')} />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

function RecoverDialog() {
  const id = useId();
  const [code, setCode] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const codeRef = useRef<HTMLInputElement>(null);
  const passphraseRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { code: codeRef, passphrase: passphraseRef, again: againRef },
    secret: 'code',
    check: () => (code.trim() ? newPassphraseProblem(passphrase, again) : { at: 'code', text: 'Enter the recovery code.' }),
    send: async () => {
      await recoverVault(code, passphrase);
      setCode('');
      setPassphrase('');
      setAgain('');
    },
  });
  return (
    <FormDialog onClose={closeVaultDialog} title="Use the recovery code" submit="Open the vault" formId={id} busy={form.busy}>
      <form id={id} onSubmit={form.submit} className={FORM}>
        <TextField
          ref={codeRef}
          mono
          label="Recovery code"
          placeholder="XXXX-XXXX-XXXX-XXXX-…"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          value={code}
          onChange={(e) => form.typing(setCode)(e.target.value)}
          readOnly={form.busy}
          error={alertText(form.errorAt('code'))}
        />
        <PassphraseField ref={passphraseRef} label="New passphrase" value={passphrase} onChange={form.typing(setPassphrase)} readOnly={form.busy} error={form.errorAt('passphrase')} />
        <PassphraseField ref={againRef} label="New passphrase again" value={again} onChange={form.typing(setAgain)} readOnly={form.busy} error={form.errorAt('again')} />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

/** For a vault nobody can open. The only proof is the typed word, so it says what is lost and what is kept. */
function RemoveVaultDialog() {
  const id = useId();
  const hasModelKeys = useModelKeys().inVault.size > 0;
  const hasTokens = useMcpTokens().inVault.size > 0;
  const [word, setWord] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { confirm: ref },
    secret: 'confirm',
    check: () => (word.trim().toLowerCase() === VAULT_REMOVE_WORD ? undefined : { at: 'confirm', text: `Type ${VAULT_REMOVE_WORD} to go on.` }),
    send: removeVault,
  });
  return (
    <FormDialog
      onClose={closeVaultDialog}
      width={440}
      title="Remove this vault?"
      description="All its entries, who has access and the log are deleted. You can then create a new vault."
      submit="Remove vault"
      danger
      formId={id}
      busy={form.busy}
    >
      <form id={id} onSubmit={form.submit} noValidate autoComplete="off" className={FORM}>
        <div className="flex gap-2.5 items-start text-[12.5px] leading-[1.45] text-ink-2">
          <Icon name="warning" size={16} className="text-warn shrink-0 mt-px" />
          <span>oIDE first saves a copy of its database in its backups folder. The vault in that copy opens only with its passphrase or recovery code.</span>
        </div>
        {hasModelKeys && <p className="m-0 text-[12.5px] leading-[1.45] text-ink-2">The API keys of your models are in this vault too. Agents on those models cannot start until you enter the keys again in Settings › Models.</p>}
        {hasTokens && <p className="m-0 text-[12.5px] leading-[1.45] text-ink-2">So are the tokens of your MCP servers. Agents cannot use those servers until you remove them in the Marketplace and add them again.</p>}
        <TextField
          ref={ref}
          label={`Type ${VAULT_REMOVE_WORD} to confirm`}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={word}
          onChange={(e) => form.typing(setWord)(e.target.value)}
          readOnly={form.busy}
          error={alertText(form.errorAt('confirm'))}
        />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

function ReplaceCodeDialog({ onCode }: { onCode: (code: string) => void }) {
  const id = useId();
  const [passphrase, setPassphrase] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const form = useVaultForm({
    fields: { passphrase: ref },
    secret: 'passphrase',
    check: () => noPassphrase(passphrase),
    send: async () => {
      onCode(await replaceRecoveryCode(passphrase));
      setPassphrase('');
    },
  });
  return (
    <FormDialog onClose={closeVaultDialog} title="Replace the recovery code" description="You get a new code. The old one stops working at once." submit="Replace" formId={id} busy={form.busy}>
      <form id={id} onSubmit={form.submit} className={FORM}>
        <PassphraseField ref={ref} value={passphrase} onChange={form.typing(setPassphrase)} readOnly={form.busy} error={form.errorAt('passphrase')} />
        <FormProblem text={form.errorAt('form')} />
      </form>
    </FormDialog>
  );
}

/** Closes only with Done, once the person says the code is saved: Escape or a click beside it would lose the code. */
function RecoveryCodeDialog({ code, onDone }: { code: string; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const groups = code.split('-');
  const half = Math.ceil(groups.length / 2);
  return (
    <Dialog
      open
      onClose={() => undefined}
      dismissOnScrim={false}
      width={480}
      title="Save your recovery code"
      description="It opens the vault if you forget the passphrase. oIDE shows it only this once."
      footer={
        <Button size={32} variant="primary" disabled={!saved} onClick={onDone}>
          Done
        </Button>
      }
    >
      <div className="flex flex-col items-center gap-3 px-3 py-4 rounded-lg border border-line-3 bg-chrome">
        <code data-testid="vault-recovery-code" className="font-mono text-[15px] leading-[1.7] text-center text-ink select-text">
          {groups.slice(0, half).join('-')}
          <br />
          {groups.slice(half).join('-')}
        </code>
        <Button icon="copy" onClick={() => void copyText(code, 'Recovery code copied')}>
          Copy
        </Button>
      </div>
      <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">
        Keep it away from this computer, on paper or in a password manager. Anyone with the code and oIDE’s files can open the vault. If you lose both the code and the passphrase, the entries are lost.
      </p>
      <Checkbox checked={saved} onChange={setSaved} label="I have saved the code somewhere else" />
    </Dialog>
  );
}
