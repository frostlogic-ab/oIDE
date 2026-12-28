import { useCallback, useEffect, useRef, useState } from 'react';
import type { VaultAccessInfo, VaultAccessListed, VaultEntrySummary, VaultLastUse } from '@oide/protocol';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { onWebResumed } from '../../lib/web/bridge';

export interface VaultEntries {
  /** By name, without their values. Null until main has answered. */
  entries: VaultEntrySummary[] | null;
  /** How many cannot be read. */
  damaged: number;
  damagedIds: readonly string[];
  access: VaultAccessListed[];
  uses: ReadonlyMap<string, VaultLastUse>;
  error?: string;
  reload(): void;
  /** Shows an entry that was just added or changed at once: the list from main may come later. */
  put(entry: VaultEntrySummary): void;
  /** Leaves out one that was just removed. */
  drop(id: string): void;
  /** Shows access that was just given at once, in place of what the same agent or project had for as long. */
  putAccess(access: VaultAccessInfo): void;
  /** Leaves out access that was just revoked. */
  dropAccess(id: string): void;
}

type Loaded = Pick<VaultEntries, 'entries' | 'damaged' | 'damagedIds' | 'access' | 'uses' | 'error'>;
const NOTHING: Loaded = { entries: null, damaged: 0, damagedIds: [], access: [], uses: new Map() };

/**
 * The entries, who has access to them and when they were last used, read again after each change. They are in no store: the
 * names are secret while the Vault is locked, and they go with the unlocked screen.
 */
export function useEntries(): VaultEntries {
  const [loaded, setLoaded] = useState(NOTHING);
  /** Only the newest answer counts. */
  const asked = useRef(0);

  const reload = useCallback(() => {
    const mine = ++asked.current;
    Promise.all([oide.invoke('vault.listEntries', undefined), oide.invoke('vault.listAccess', undefined), oide.invoke('vault.listUses', undefined)]).then(
      ([{ entries, damaged }, { access }, uses]) => {
        if (mine === asked.current) setLoaded({ entries, damaged: damaged.length, damagedIds: damaged, access, uses: new Map(uses.map((u) => [u.entry, u])) });
      },
      (err: unknown) => {
        // Locked meanwhile: the screen changes on its own.
        if (mine === asked.current && ipcErrorCode(err) !== 'locked') setLoaded((l) => ({ ...l, error: ipcErrorMessage(err) }));
      },
    );
  }, []);

  useEffect(() => {
    reload();
    const offs = [oide.on('vault.entryChanged', reload), oide.on('vault.accessChanged', reload), onWebResumed(reload)];
    return () => offs.forEach((off) => off());
  }, [reload]);

  const put = useCallback((entry: VaultEntrySummary) => {
    setLoaded((l) => ({ ...l, entries: [...(l.entries ?? []).filter((e) => e.id !== entry.id), entry].sort((a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt) }));
  }, []);

  const drop = useCallback((id: string) => {
    setLoaded((l) => ({ ...l, entries: l.entries?.filter((e) => e.id !== id) ?? null }));
  }, []);

  const putAccess = useCallback(
    (given: VaultAccessInfo) => {
      const replaced = (a: VaultAccessInfo) => a.id === given.id || (a.entry === given.entry && a.how === given.how && a.holder.kind === given.holder.kind && a.holder.id === given.holder.id);
      setLoaded((l) => ({ ...l, access: [...l.access.filter((a) => !replaced(a)), given] }));
      // Also so that an answer from before it does not take it away again.
      reload();
    },
    [reload],
  );

  const dropAccess = useCallback(
    (id: string) => {
      setLoaded((l) => ({ ...l, access: l.access.filter((a) => a.id !== id) }));
      reload();
    },
    [reload],
  );

  return { ...loaded, reload, put, drop, putAccess, dropAccess };
}

/** "oide and 1 agent" or "2 projects", and whether that is more than one; undefined when nobody has access. */
export function whoHas(access: readonly VaultAccessInfo[]): { who: string; many: boolean } | undefined {
  const holders = new Map(access.map(({ holder }) => [`${holder.kind} ${holder.id}`, holder]));
  const projects = [...holders.values()].filter((h) => h.kind === 'project');
  const agents = holders.size - projects.length;
  const parts = [
    projects.length > 1 ? `${projects.length} projects` : projects[0]?.name,
    agents ? `${agents} ${agents === 1 ? 'agent' : 'agents'}` : undefined,
  ].filter(Boolean);
  return holders.size ? { who: parts.join(' and '), many: holders.size > 1 } : undefined;
}

/** In the list: "oide and 1 agent" or "No access given". */
export const accessText = (access: readonly VaultAccessInfo[]): string => whoHas(access)?.who ?? 'No access given';
