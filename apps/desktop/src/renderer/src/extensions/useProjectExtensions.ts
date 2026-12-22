import { useCallback, useEffect, useState } from 'react';
import type { InstalledExtension } from '@oide/protocol';
import { invokeOr, ipcErrorMessage, oide } from '../lib/bridge';
import { useProjects } from '../stores/projects';

/** The installed extensions, and which of them give a project's agents their tools. */
export interface ProjectExtensions {
  projectId: string;
  installed: InstalledExtension[];
  /** Ids on for the project, as main answers them (`extensions.enabledFor`): its trusted `.oide/extensions.json` included. */
  on: ReadonlySet<string>;
}

/**
 * The extensions on for `projectId`, read again when they change, when the project does and when its trust does.
 * `data` is undefined until both reads answered for this project, and after a failed one (`error`): never another
 * project's answer, and never an empty list that only means "could not read".
 */
export function useProjectExtensions(projectId: string): { data: ProjectExtensions | undefined; error: string | undefined; reload: () => void } {
  const [data, setData] = useState<ProjectExtensions>();
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  // An untrusted project's file counts for nothing, so trusting it can turn extensions on.
  const trusted = useProjects((s) => s.list.find((p) => p.id === projectId)?.trusted);
  useEffect(() => {
    // The newest read wins: an answer from before a change must not replace the one after it.
    let run = 0;
    const read = async (list?: InstalledExtension[]) => {
      const mine = ++run;
      try {
        const [installed, ids] = await Promise.all([
          list ?? invokeOr('extensions.installed', undefined, [] as InstalledExtension[]),
          projectId ? oide.invoke('extensions.enabledFor', { projectId }) : [],
        ]);
        if (mine !== run) return;
        setData({ projectId, installed, on: new Set(ids) });
        setError(undefined);
      } catch (err) {
        if (mine !== run) return;
        setData(undefined);
        setError(ipcErrorMessage(err));
      }
    };
    setError(undefined);
    void read();
    const off = oide.on('extensions.changed', (list) => void read(list));
    return () => {
      run = -1;
      off();
    };
  }, [projectId, trusted, tick]);
  return { data: data?.projectId === projectId ? data : undefined, error, reload: useCallback(() => setTick((t) => t + 1), []) };
}
