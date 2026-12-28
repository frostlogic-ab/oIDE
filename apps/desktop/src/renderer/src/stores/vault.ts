import { create } from 'zustand';
import { VAULT_REMOVE_WORD } from '@oide/protocol';
import type { CommandInput, CommandName, CommandOutput, VaultStatus, VaultUnlocked } from '@oide/protocol';
import { ipcErrorCode, isNotImplemented, oide } from '../lib/bridge';
import { isWebMode, onWebResumed } from '../lib/web/bridge';
import { toast, useUi, type ToastLevel } from './ui';

/** What is open over the window (screens/Vault/VaultDialogs.tsx, one host for the whole app). */
export type VaultDialogId = 'create' | 'unlock' | 'recover' | 'replace' | 'remove';

/**
 * The Vault as this window sees it (ADR 0068, wiki screen-vault.md): main's status and which dialog is open. A passphrase
 * or a recovery code never goes in here: the dialogs keep them in their own fields, and pass them on as arguments.
 */
interface VaultState {
  /** Null until main has answered. */
  status: VaultStatus | null;
  /** Someone locked it since this window opened, so that oIDE restarted is not why it is locked. */
  lockedByHand: boolean;
  dialog: VaultDialogId | null;
  /** On a server: something waits for the passphrase in this tab (`asPerson`). Called with whether it was given. */
  confirm: ((given: boolean) => void) | null;
  refresh(): Promise<void>;
}

/** Counts `vault.changed`, so that an answer that took longer does not undo what an event has said since. */
let events = 0;

const TOAST = 'vault:';
/**
 * For a message with the name of an entry, which is secret while the Vault is locked: it goes at the lock. A later message
 * `about` the same thing takes its place, so that "can now use" is not still there after "can no longer use".
 */
export const vaultToast = (about: string, message: string, level: ToastLevel): void => void toast(message, level, { key: `${TOAST}${about}` });

function apply(next: VaultStatus): void {
  if (next.state === 'locked') for (const t of useUi.getState().toasts) if (t.key?.startsWith(TOAST)) useUi.getState().dismissToast(t.id);
  useVault.setState((s) => {
    // `refused` is about this page: only its own `vault.status` says it, never an event (packages/protocol/src/vault.ts).
    const refused = next.refused ?? s.status?.refused;
    return {
      status: refused ? { ...next, refused } : next,
      lockedByHand: next.state === 'locked' && (s.lockedByHand || s.status?.state === 'unlocked'),
    };
  });
}

export const useVault = create<VaultState>()(() => ({
  status: null,
  lockedByHand: false,
  dialog: null,
  confirm: null,
  refresh: async () => {
    try {
      await readVaultStatus();
    } catch (err) {
      if (!isNotImplemented(err)) throw err;
    }
  },
}));

/** Main's status as of now, which this window then shows too. Rejects when main did not answer: what is shown may be old then. */
export async function readVaultStatus(): Promise<VaultStatus> {
  const before = events;
  const status = await oide.invoke('vault.status', undefined);
  const now = useVault.getState().status;
  apply(events === before || !now ? status : { ...now, refused: status.refused });
  return useVault.getState().status!;
}

/** Opens one of the Vault's dialogs over any screen: "unlock" is what a screen that needs the Vault open asks for. */
export const openVaultDialog = (dialog: VaultDialogId): void => useVault.setState({ dialog });
export const closeVaultDialog = (): void => useVault.setState({ dialog: null });

/**
 * Runs a command that changes an entry. On a server main takes it only from a tab where the passphrase was given: this asks
 * for it once, over whatever is open, and runs the command again.
 */
export async function asPerson<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (ipcErrorCode(err) !== 'needs_proof') throw err;
    const given = await new Promise<boolean>((resolve) => {
      useVault.getState().confirm?.(false);
      useVault.setState({ confirm: resolve });
    });
    if (!given) throw new Error('Nothing was changed: this needs your passphrase first.', { cause: err });
    return run();
  }
}
export function endConfirm(given: boolean): void {
  const { confirm } = useVault.getState();
  useVault.setState({ confirm: null });
  confirm?.(given);
}

/**
 * The passphrase was typed in this tab just now, so on a server the tab need not ask for it again. Elsewhere, and when it
 * fails, nothing is lost: the first command that needs it asks.
 */
const confirmTab = async (passphrase: string): Promise<void> => {
  if (isWebMode()) await oide.invoke('vault.confirmTab', { passphrase }).catch(() => undefined);
};

/** Runs a command that answers with the new status, and takes that over unless an event was faster. */
async function change<K extends CommandName>(command: K, input: CommandInput<K>, statusOf: (output: CommandOutput<K>) => VaultStatus): Promise<CommandOutput<K>> {
  const before = events;
  const output = await oide.invoke(command, input);
  if (events === before) apply(statusOf(output));
  return output;
}

const statusAlone = ({ agents: _agents, ...status }: VaultUnlocked): VaultStatus => status;

/** "Vault unlocked. 2 agents carry on. 1 needs your answer." */
export function unlockedText({ carryOn, needAnswer }: VaultUnlocked['agents']): string {
  const agents = (n: number) => (n === 1 ? '1 agent' : `${n} agents`);
  return [
    'Vault unlocked.',
    ...(carryOn ? [`${agents(carryOn)} ${carryOn === 1 ? 'carries' : 'carry'} on.`] : []),
    ...(needAnswer ? [`${carryOn ? needAnswer : agents(needAnswer)} ${needAnswer === 1 ? 'needs' : 'need'} your answer.`] : []),
  ].join(' ');
}

const sayUnlocked = ({ agents }: VaultUnlocked): void => void toast(unlockedText(agents), 'success');

/** Resolves to the recovery code, which is given this one time: the caller shows it and keeps it nowhere else. */
export const createVault = async (passphrase: string): Promise<string> => {
  const { recoveryCode } = await change('vault.create', { passphrase }, (o) => o.status);
  await confirmTab(passphrase);
  return recoveryCode;
};
export const unlockVault = async (passphrase: string): Promise<void> => {
  sayUnlocked(await change('vault.unlock', { passphrase }, statusAlone));
  await confirmTab(passphrase);
};
export const lockVault = async (): Promise<void> => void (await change('vault.lock', undefined, (o) => o));
/** For one nobody can open. Main copies the database first; the message says where that copy is. */
export const removeVault = async (): Promise<void> => {
  const { copy } = await change('vault.remove', { confirm: VAULT_REMOVE_WORD }, (o) => o.status);
  toast(`Vault removed. A copy of the database from before is in oIDE’s backups folder: ${copy}`, 'success');
};
/** Opens it with the code and sets a new passphrase. */
export const recoverVault = async (code: string, passphrase: string): Promise<void> => {
  sayUnlocked(await change('vault.recover', { code, passphrase }, statusAlone));
  await confirmTab(passphrase);
};
/** Resolves to the new code, also given once. */
export const replaceRecoveryCode = async (passphrase: string): Promise<string> => (await oide.invoke('vault.replaceRecoveryCode', { passphrase })).recoveryCode;

/** Follows main's status; on the web also after the event stream was away, since events were missed then. */
export function connectVault(): () => void {
  const offs = [
    oide.on('vault.changed', (status) => {
      events++;
      apply(status);
    }),
    onWebResumed(() => void useVault.getState().refresh().catch(() => undefined)),
  ];
  return () => offs.forEach((off) => off());
}
