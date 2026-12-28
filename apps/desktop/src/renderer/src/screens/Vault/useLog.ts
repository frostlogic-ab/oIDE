import { useEffect, useRef, useState } from 'react';
import type { VaultLogRead, VaultLogRow } from '@oide/protocol';
import { ipcErrorCode, ipcErrorMessage, oide } from '../../lib/bridge';
import { onWebResumed } from '../../lib/web/bridge';
import { toast } from '../../stores/ui';
import { toItems } from './log';

/** Rows, not what is shown: an agent's ask and what came of it are several. */
export const LOG_PAGE = 100;

export interface LogFilter {
  entryId?: string;
  agentId?: string;
  projectId?: string;
}

export interface VaultLogData {
  /** Newest first. Null until main has answered. */
  rows: VaultLogRow[] | null;
  /** There are older ones. */
  more: boolean;
  /** Older ones are on their way. */
  loading: boolean;
  loadMore(): void;
  /** The agents that can be opened. */
  existing: ReadonlySet<string>;
  /** What the log can be filtered by. */
  agents: VaultLogRead['agents'];
  projects: VaultLogRead['projects'];
  error?: string;
  retry(): void;
}

interface Loaded {
  rows: VaultLogRow[] | null;
  next?: number;
  existing: ReadonlySet<string>;
  error?: string;
}
const NOTHING: Loaded = { rows: null, existing: new Set() };

/**
 * The audit log, page by page, and its new rows as they are written. `keepPlace` runs the update that puts new rows on
 * top. The rows are in no store, like the entries (useEntries.ts).
 */
export function useLog({ entryId, agentId, projectId }: LogFilter, keepPlace: (update: () => void) => void): VaultLogData {
  const [loaded, setLoaded] = useState(NOTHING);
  const [names, setNames] = useState<Pick<VaultLogRead, 'agents' | 'projects'>>({ agents: [], projects: [] });
  const [loading, setLoading] = useState(false);
  const actions = useRef({ loadMore: () => {}, refresh: () => {} });
  const place = useRef(keepPlace);
  useEffect(() => {
    place.current = keepPlace;
  });

  useEffect(() => {
    let alive = true;
    let have = NOTHING;
    let busy = false;
    let again = false;
    let older = false;
    const read = (before?: number) => oide.invoke('vault.readLog', { entryId, agentId, projectId, before, limit: LOG_PAGE });
    const show = (next: Loaded) => setLoaded((have = next));
    /** What these pages say of their agents counts; the others stay as they were. */
    const withAgents = (pages: readonly VaultLogRead[]) => {
      const here = new Set(pages.flatMap((p) => p.rows.flatMap(({ event: e }) => (e.kind === 'access' && e.agent ? [e.agent.id] : []))));
      return new Set([...[...have.existing].filter((id) => !here.has(id)), ...pages.flatMap((p) => p.existing)]);
    };
    // Locked meanwhile: the screen changes on its own.
    const failed = (err: unknown, tell: (message: string) => void) => void (alive && ipcErrorCode(err) !== 'locked' && tell(ipcErrorMessage(err)));

    /** The newest rows, down to the newest one that is here already. */
    const refresh = async () => {
      if (busy) return void (again = true);
      busy = true;
      try {
        do {
          again = false;
          const top = have.rows?.[0]?.seq;
          let page = await read();
          const pages = [page];
          while (alive && top !== undefined && page.next !== undefined && page.next > top) {
            page = await read(page.next);
            pages.push(page);
          }
          if (!alive) return;
          const { agents, projects } = page;
          setNames({ agents, projects });
          const existing = withAgents(pages);
          const found = pages.flatMap((p) => p.rows);
          if (top === undefined) show({ rows: found, next: page.next, existing });
          else {
            const added = found.filter((r) => r.seq > top);
            const next = { rows: [...added, ...have.rows!], next: have.next, existing };
            if (added.length) place.current(() => show(next));
            else show(next);
          }
        } while (again);
      } catch (err) {
        failed(err, (error) => show({ ...have, error }));
      } finally {
        busy = false;
      }
    };

    const loadMore = async () => {
      if (older || have.next === undefined) return;
      older = true;
      setLoading(true);
      try {
        // Older rows of asks that are shown already add nothing to see, so then it goes on.
        for (const shown = toItems(have.rows ?? []).length; have.next !== undefined && toItems(have.rows ?? []).length === shown; ) {
          const page = await read(have.next);
          if (!alive) return;
          show({ rows: [...(have.rows ?? []), ...page.rows], next: page.next, existing: withAgents([page]) });
        }
      } catch (err) {
        failed(err, (message) => toast(`Could not read older rows: ${message}`, 'error'));
      } finally {
        older = false;
        if (alive) setLoading(false);
      }
    };

    setLoaded(NOTHING);
    setLoading(false);
    actions.current = { loadMore: () => void loadMore(), refresh: () => void refresh() };
    void refresh();
    const offs = [oide.on('vault.logChanged', () => void refresh()), onWebResumed(() => void refresh())];
    return () => {
      alive = false;
      offs.forEach((off) => off());
    };
  }, [entryId, agentId, projectId]);

  return {
    rows: loaded.rows,
    more: loaded.next !== undefined,
    loading,
    loadMore: () => actions.current.loadMore(),
    existing: loaded.existing,
    ...names,
    error: loaded.error,
    retry: () => actions.current.refresh(),
  };
}
