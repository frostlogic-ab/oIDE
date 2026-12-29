import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommandOutput } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { invokeOr, ipcErrorMessage, isDeclined, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';

/** `checks.forProject`: the project's checks as its main checkout declares them, and whether they are accepted here. */
export type ProjectChecksInfo = CommandOutput<'checks.forProject'>;

/**
 * The project's declared checks (`checks.forProject`), loaded on mount and when the project (or its
 * trust) changes, and when they were accepted or saved elsewhere (`checks.listChanged`); `reload` after an accept or a save here. `info` is null while loading, and stays null
 * when main has no handler for it.
 */
export function useProjectChecks(projectId: string | undefined, trusted?: boolean) {
  const [info, setInfo] = useState<ProjectChecksInfo | null>(null);
  const [error, setError] = useState<string>();
  // Only the latest request may set state: a slow answer for the previous project is dropped.
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    if (!projectId) {
      setInfo(null);
      return;
    }
    try {
      const next = await invokeOr('checks.forProject', { projectId }, null);
      if (n !== seq.current) return;
      setInfo(next);
      setError(undefined);
    } catch (err) {
      if (n !== seq.current) return;
      setError(ipcErrorMessage(err));
    }
  }, [projectId]);
  useEffect(() => {
    setInfo(null);
    setError(undefined);
    void reload();
  }, [reload, trusted]);
  useEffect(() => oide.on('checks.listChanged', (e) => void (e.projectId === projectId && reload())), [projectId, reload]);
  return { info, error, reload };
}

/**
 * Accepts the list as shown (`checks.accept`): main confirms in a native dialog that lists every command, and refuses
 * when the file changed meanwhile. Accepted, declined or changed, `reload` then reads the list as it is now.
 * Resolves true only when it was accepted. Cancel in the dialog is not an error; any other refusal shows one.
 */
export function useAcceptChecks(projectId: string, reload: () => void | Promise<void>) {
  const [busy, setBusy] = useState(false);
  const accept = async (hash: string): Promise<boolean> => {
    setBusy(true);
    let accepted = false;
    try {
      await oide.invoke('checks.accept', { projectId, hash });
      accepted = true;
    } catch (err) {
      if (!isDeclined(err)) toast(`Couldn't accept the checks: ${ipcErrorMessage(err)}`, 'error');
    }
    try {
      await reload();
    } finally {
      setBusy(false);
    }
    return accepted;
  };
  return { busy, accept };
}

/** Whether there is a list a person can accept here: a trusted project's, and not accepted as it is now. */
export const canAcceptChecks = (info: ProjectChecksInfo): boolean => info.trusted && info.checks.length > 0 && !info.accepted;

/**
 * The list in the main checkout is not accepted on this computer, so oIDE does not run it: "This project
 * has checks…" when none ever was (`acceptedBefore` false), "This project's checks changed" when another
 * one was. Lists every command; Accept asks main, which confirms in a native dialog and refuses when the
 * file changed meanwhile.
 */
export function ChecksAcceptBanner({ projectId, info, onAccepted }: { projectId: string; info: ProjectChecksInfo; onAccepted(): void | Promise<void> }) {
  const { busy, accept } = useAcceptChecks(projectId, onAccepted);
  if (!canAcceptChecks(info)) return null;
  const first = info.acceptedBefore === false;
  return (
    <div role="region" aria-label="Checks to accept" className="flex flex-col gap-2 p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45]">
      <span className="flex items-center gap-1.5 font-semibold text-warn">
        <Icon name="alert-circle" size={15} className="shrink-0" />
        {first ? "This project has checks. oIDE runs them on agents' work once you accept them." : "This project's checks changed"}
      </span>
      <span className="text-ink-2">
        {first
          ? 'You accept them once on this computer. Read the commands first: they run with your permissions.'
          : 'oIDE runs these commands in agent worktrees only once you accept them on this computer. Read them first: they run with your permissions.'}
      </span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
        {info.checks.map((c) => (
          <li key={c.id} className="flex flex-col gap-0.5 min-w-0">
            <span className="text-ink">{c.name}</span>
            <code className="font-mono text-[11.5px] text-ink-2 bg-chrome rounded-sm px-1.5 py-1 break-all whitespace-pre-wrap">{c.command}</code>
          </li>
        ))}
      </ul>
      <Button variant="warn" size={28} className="self-start" loading={busy} onClick={() => void accept(info.hash)}>
        Accept
      </Button>
    </div>
  );
}
