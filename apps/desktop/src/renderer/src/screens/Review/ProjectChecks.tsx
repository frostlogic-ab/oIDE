import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommandOutput } from '@oide/protocol';
import { Button, Icon } from '@oide/ui';
import { invokeOr, ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';

/** `checks.forProject`: the project's checks as its main checkout declares them, and whether they are accepted here. */
export type ProjectChecksInfo = CommandOutput<'checks.forProject'>;

/** Every `useProjectChecks` of a project reloads when its checks were saved or accepted somewhere else. */
const changedListeners = new Set<(projectId: string) => void>();
export function projectChecksChanged(projectId: string): void {
  for (const l of changedListeners) l(projectId);
}

/**
 * The project's declared checks (`checks.forProject`), loaded on mount and when the project (or its
 * trust) changes; `reload` after an accept or a save. `info` is null while loading, and stays null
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
  useEffect(() => {
    const l = (id: string) => {
      if (id === projectId) void reload();
    };
    changedListeners.add(l);
    return () => void changedListeners.delete(l);
  }, [projectId, reload]);
  return { info, error, reload };
}

/**
 * "This project's checks changed": the list in the main checkout is not the one a person accepted on
 * this computer (or none was ever accepted), so oIDE does not run it. Lists every command; Accept
 * asks main, which confirms in a native dialog and refuses when the file changed meanwhile.
 */
export function ChecksAcceptBanner({ projectId, info, onAccepted }: { projectId: string; info: ProjectChecksInfo; onAccepted(): void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  if (!info.trusted || info.checks.length === 0 || info.accepted) return null;
  const accept = async () => {
    setBusy(true);
    try {
      await oide.invoke('checks.accept', { projectId, hash: info.hash });
      await onAccepted();
    } catch (err) {
      toast(`Couldn't accept the checks: ${ipcErrorMessage(err)}`, 'error');
      // The list may have changed on disk since it was shown: show the current one.
      await onAccepted();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="region" aria-label="Checks to accept" className="flex flex-col gap-2 p-3 rounded-lg border border-warn-line bg-warn-bg text-[12.5px] leading-[1.45]">
      <span className="flex items-center gap-1.5 font-semibold text-warn">
        <Icon name="alert-circle" size={15} />
        This project's checks changed
      </span>
      <span className="text-ink-2">
        oIDE runs these commands in agent worktrees only once you accept them on this computer. Read them first: they run with your permissions.
      </span>
      <ul className="list-none m-0 p-0 flex flex-col gap-1.5">
        {info.checks.map((c) => (
          <li key={c.id} className="flex flex-col gap-0.5 min-w-0">
            <span className="text-ink">{c.name}</span>
            <code className="font-mono text-[11.5px] text-ink-2 bg-chrome rounded-sm px-1.5 py-1 break-all whitespace-pre-wrap">{c.command}</code>
          </li>
        ))}
      </ul>
      <Button variant="warn" size={28} className="self-start" loading={busy} onClick={() => void accept()}>
        Accept
      </Button>
    </div>
  );
}
