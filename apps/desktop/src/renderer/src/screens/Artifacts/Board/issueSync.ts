/**
 * GitHub issues as cards (kanban-boards.md › Sources), on the board screen: the board's sync status from
 * main (`issues.status`, then `issues.changed` as syncs run), Sync now and Refresh from issue. Main
 * keeps the status on this machine only; the sources themselves are in board.json (`set_sources`).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ISSUE_SYNC_REASON_TEXT, parseIssueUrl, type IssueSyncStatus } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../../lib/bridge';
import { plural } from '../../../lib/format';
import { toast } from '../../../stores/ui';
import { relativeTime } from '../model';

export interface IssueSync {
  /** Null until loaded (or when main has no issue sync). */
  status: IssueSyncStatus | null;
  syncNow(): Promise<void>;
  /** Refresh from issue: true when the body was replaced. */
  refreshCard(cardId: string): Promise<boolean>;
}

/** The board's issue sync: loaded on open and when the board's version changes, then pushed by main. */
export function useIssueSync(boardId: string, version: number): IssueSync {
  const [status, setStatus] = useState<IssueSyncStatus | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const out = await oide.invoke('issues.status', { boardId });
      if (n === seq.current) setStatus(out);
    } catch {
      // An older main, or the board can't be read: no sync line.
    }
  }, [boardId]);
  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(
    () =>
      oide.on('issues.changed', (s) => {
        if (s.boardId !== boardId) return;
        seq.current++;
        setStatus(s);
      }),
    [boardId],
  );
  const syncNow = useCallback(async () => {
    try {
      seq.current++;
      setStatus(await oide.invoke('issues.sync', { boardId }));
    } catch (err) {
      toast(`Couldn't sync the issues: ${ipcErrorMessage(err)}`, 'error');
    }
  }, [boardId]);
  const refreshCard = useCallback(
    async (cardId: string) => {
      try {
        seq.current++;
        setStatus(await oide.invoke('issues.refreshCard', { boardId, cardId }));
        return true;
      } catch (err) {
        toast(`Couldn't refresh the card from its issue: ${ipcErrorMessage(err)}`, 'error');
        return false;
      }
    },
    [boardId],
  );
  return { status, syncNow, refreshCard };
}

/**
 * The board header's line: "12 issues · synced 3m ago", "Syncing issues…", why it does not sync, or the
 * last error. Undefined for a board without a source.
 */
export function issueSyncLine(s: IssueSyncStatus, now = Date.now()): string | undefined {
  if (!s.sources) return undefined;
  if (s.syncing) return 'Syncing issues…';
  const count = plural(s.issues, 'issue');
  if (s.reason) return `${count} · not syncing: ${ISSUE_SYNC_REASON_TEXT[s.reason]}`;
  const last = s.last;
  if (!last) return `${count} · not synced yet`;
  if (last.outcome === 'error') return `${count} · the last sync failed ${relativeTime(last.at, now)}: ${last.error ?? 'gh failed'}`;
  if (last.outcome === 'unavailable') return `${count} · not syncing: ${ISSUE_SYNC_REASON_TEXT[last.reason ?? 'gh-missing']}`;
  return `${count} · synced ${relativeTime(last.at, now)}`;
}

/** What the last sync did, for Board settings › Sources ("Added 3 cards, 1 issue changed, 1 closed"). */
export function lastSyncText(s: IssueSyncStatus, now = Date.now()): string {
  const last = s.last;
  if (!last) return 'Not synced yet.';
  const when = relativeTime(last.at, now);
  if (last.outcome === 'error') return `Last sync ${when} failed: ${last.error ?? 'gh failed'}`;
  if (last.outcome === 'unavailable') return `Last sync ${when} could not run: ${ISSUE_SYNC_REASON_TEXT[last.reason ?? 'gh-missing']}`;
  const parts = [`${plural(last.open, 'open issue')}`, last.added ? `${plural(last.added, 'card')} added` : 'nothing new', last.changed ? `${plural(last.changed, 'issue')} changed` : '', last.closed ? `${last.closed} closed` : ''].filter(Boolean);
  return `Last sync ${when}: ${parts.join(', ')}.`;
}

/** "Sync now" is not possible until `nextAt`: the label of its tooltip. */
export function syncNowTitle(s: IssueSyncStatus | null, now = Date.now()): string {
  if (!s || !s.sources) return 'Add a GitHub Issues source in Columns and properties › Sources first';
  if (s.reason) return ISSUE_SYNC_REASON_TEXT[s.reason];
  if (s.syncing) return 'Syncing…';
  if (s.nextAt && s.nextAt > now) return `A board syncs at most every 2 minutes: next in ${Math.max(1, Math.ceil((s.nextAt - now) / 1000))} s`;
  return 'Read the issues with your gh now';
}

/** "#12 in owner/repo" for an issue link. */
export function issueLabel(url: string): string {
  const ref = parseIssueUrl(url);
  return ref ? `#${ref.number} in ${ref.owner}/${ref.repo}` : url;
}
