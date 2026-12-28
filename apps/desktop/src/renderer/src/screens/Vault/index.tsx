/**
 * Vault (rail, under Source control; ADR 0068, docs/wiki/pages/screen-vault.md): make the Vault, unlock and lock it, and
 * replace its recovery code. The dialogs are in VaultDialogs.tsx, which App renders over every screen.
 */
import { useEffect, useId, useRef, type ReactNode, type Ref } from 'react';
import type { VaultStatus } from '@oide/protocol';
import { Button, EmptyState, Icon, SectionLabel, Spinner } from '@oide/ui';
import { ipcErrorMessage } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { lockVault, openVaultDialog, useVault } from '../../stores/vault';
import { NeedsHttps } from './parts';
import { UnlockForm } from './UnlockForm';
import { atTime, sinceTime } from './time';

export default function VaultScreen() {
  const status = useVault((s) => s.status);
  const stateRef = useStateFocus(status?.state);
  return (
    <main className="relative flex-1 min-w-0 h-full overflow-y-auto px-6 py-5 phone:px-4 phone:py-4 box-border bg-ground" data-testid="vault-screen">
      <div className="max-w-[860px] mx-auto flex flex-col text-[13px]">
        {/* The header of a phone says it already. */}
        <h1 className="phone:sr-only m-0 mb-1.5 text-[18px] font-semibold">Vault</h1>
        <p className="m-0 text-[12.5px] text-ink-3 leading-[1.45]">Credentials and SSH keys that agents can use, but only with your permission.</p>
        <Body status={status} stateRef={stateRef} />
      </div>
    </main>
  );
}

function Body({ status, stateRef }: { status: VaultStatus | null; stateRef: Ref<HTMLElement> }) {
  if (!status) return <Spinner className="self-center py-16" />;
  if (status.state === 'off') return <EmptyState icon="lock" className="py-16" title="The vault is not available yet" description="This version of oIDE does not have it switched on." />;
  if (status.refused) return <NeedsHttps className="mt-4" />;
  if (status.state === 'none') return <NoVault stateRef={stateRef} />;
  if (status.state === 'locked') return <Locked runningSince={status.runningSince} stateRef={stateRef} />;
  return <Unlocked since={status.unlockedSince} stateRef={stateRef} />;
}

/** The words that say the state. They take the focus when what had it is gone, so a screen reader says what changed. */
function StateText({ children, className, ref }: { children: ReactNode; className?: string; ref: Ref<HTMLElement> }) {
  return (
    <b ref={ref} tabIndex={-1} className={`font-semibold outline-none ${className ?? ''}`}>
      {children}
    </b>
  );
}

function useStateFocus(state: VaultStatus['state'] | undefined): Ref<HTMLElement> {
  const ref = useRef<HTMLElement>(null);
  const shown = useRef(state);
  /** The state changed, but a dialog still has the focus: it goes when that closes. */
  const due = useRef(false);
  useEffect(() => {
    if (shown.current && shown.current !== state) due.current = true;
    shown.current = state;
    const settle = () => {
      if (!due.current || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      due.current = false;
      if (!document.activeElement || document.activeElement === document.body) ref.current?.focus();
    };
    // After the browser took the focus from what was removed, here and with each dialog that closes.
    const watch = new MutationObserver(settle);
    if (due.current) watch.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(settle, 0);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [state]);
  return ref;
}

function NoVault({ stateRef }: { stateRef: Ref<HTMLElement> }) {
  return (
    <EmptyState
      icon="lock"
      className="py-16"
      title={<StateText ref={stateRef}>No vault yet</StateText>}
      description="Keep tokens, logins and SSH keys here, encrypted. Agents can use one only when you allow it."
      action={
        <Button size={32} variant="primary" onClick={() => openVaultDialog('create')}>
          Create vault…
        </Button>
      }
    />
  );
}

function Locked({ runningSince, stateRef }: { runningSince: number; stateRef: Ref<HTMLElement> }) {
  const byHand = useVault((s) => s.lockedByHand);
  return (
    <UnlockForm
      id={useId()}
      className="mt-4 flex flex-col gap-3.5 p-4 rounded-xl border border-line-2 bg-card"
      surface="chrome"
      hint="It then stays open until oIDE restarts again."
      header={
        <div className="flex items-start gap-3">
          <span className="flex items-center justify-center w-10 h-10 shrink-0 rounded-lg bg-ground border border-line-2 text-ink-3">
            <Icon name="lock" size={18} />
          </span>
          <span className="flex flex-col gap-[3px]">
            <StateText ref={stateRef} className="text-[14px]">
              The vault is locked
            </StateText>
            <span className="text-[12.5px] text-ink-3 leading-[1.45]">
              {!byHand && `oIDE restarted ${atTime(runningSince)}. `}Names, values, access and the log are encrypted until you enter the passphrase.
            </span>
          </span>
        </div>
      }
      trailing={(busy) => (
        <Button size={36} variant="primary" type="submit" loading={busy} className="h-[34px]">
          Unlock
        </Button>
      )}
    />
  );
}

function Unlocked({ since, stateRef }: { since: number; stateRef: Ref<HTMLElement> }) {
  const lock = () => void lockVault().catch((err: unknown) => toast(`Could not lock the vault: ${ipcErrorMessage(err)}`, 'error'));
  return (
    <>
      <div className="mt-4 flex items-center gap-3 px-3.5 py-3 rounded-xl border border-ok-line bg-ok-bg-2">
        <span aria-hidden="true" className="w-2 h-2 rounded-full bg-ok shrink-0" />
        <span className="flex-1 min-w-0 flex flex-col gap-0.5">
          <StateText ref={stateRef}>Unlocked since {sinceTime(since)}</StateText>
          <span className="text-[12px] leading-[1.45] text-ink-3">It stays open until oIDE restarts.</span>
        </span>
        <Button size={32} onClick={lock}>
          Lock now
        </Button>
      </div>
      <section className="mt-[22px]">
        <SectionLabel as="h2">Recovery</SectionLabel>
        <div className="flex items-center gap-4 py-3.5 phone:flex-wrap">
          <span className="flex-1 min-w-[180px] flex flex-col gap-[3px]">
            <b className="font-semibold">Recovery code</b>
            <span className="text-[12.5px] text-ink-3 leading-[1.45]">Opens the vault if you forget the passphrase. A new code replaces the old one.</span>
          </span>
          <Button size={32} onClick={() => openVaultDialog('replace')}>
            Replace code…
          </Button>
        </div>
      </section>
    </>
  );
}
