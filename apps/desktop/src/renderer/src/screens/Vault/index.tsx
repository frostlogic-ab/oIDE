/**
 * Vault (rail, under Source control; ADR 0068, docs/wiki/pages/screen-vault.md): make the Vault, unlock it, and what
 * it holds once it is unlocked (Unlocked.tsx). The dialogs are in VaultDialogs.tsx, which App renders over every screen.
 */
import { useEffect, useId, useRef, type Ref } from 'react';
import type { VaultStatus } from '@oide/protocol';
import { Button, EmptyState, Icon, Spinner } from '@oide/ui';
import { openVaultDialog, useVault } from '../../stores/vault';
import { NeedsHttps, StateText, VaultPage } from './parts';
import { Unlocked } from './Unlocked';
import { UnlockForm } from './UnlockForm';
import { atTime } from './time';
import { WaitingForVault } from './Waiting';

export default function VaultScreen() {
  const status = useVault((s) => s.status);
  const stateRef = useStateFocus(status?.state);
  // The entries bring a panel beside the page.
  if (status?.state === 'unlocked' && !status.refused) return <Unlocked since={status.unlockedSince} stateRef={stateRef} />;
  return (
    <VaultPage>
      <Body status={status} stateRef={stateRef} />
    </VaultPage>
  );
}

function Body({ status, stateRef }: { status: VaultStatus | null; stateRef: Ref<HTMLElement> }) {
  if (!status) return <Spinner className="self-center py-16" />;
  if (status.refused) return <NeedsHttps className="mt-4" />;
  if (status.state === 'none') return <NoVault stateRef={stateRef} />;
  return (
    <>
      <Locked runningSince={status.runningSince} stateRef={stateRef} />
      <WaitingForVault />
      <p className="mt-4 mb-0 text-[12.5px] text-ink-3 leading-[1.45]">
        Not your vault, or lost both the passphrase and the recovery code?{' '}
        <button type="button" className="border-0 bg-transparent p-0 text-link hover:text-link-hover hover:underline text-[12.5px] touch:min-h-11" onClick={() => openVaultDialog('remove')}>
          Remove this vault…
        </button>
      </p>
    </>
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
