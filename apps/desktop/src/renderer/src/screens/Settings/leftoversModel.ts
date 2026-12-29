import type { AgentLeftover, AgentLeftovers, CommandInput } from '@oide/protocol';

export type RemoveItem = CommandInput<'git.leftoverRemove'>['items'][number];

/** Why a row cannot be deleted here, as the row says it. */
export function blockLabel(row: AgentLeftover): string | undefined {
  switch (row.blocked) {
    case 'live-agent':
      return 'Agent on the Agents screen';
    case 'open-pr':
      return row.pr ? `PR #${row.pr.number} ${row.pr.state === 'draft' ? 'draft' : 'open'}` : 'PR open';
    case 'pr-unknown':
      return 'Pushed; PR not checked';
    case 'checked-out':
      return 'Checked out elsewhere';
    case 'locked':
      return 'Worktree locked';
    default:
      return undefined;
  }
}

/** The longer reason, for the row's tooltip and screen readers. */
export function blockReason(row: AgentLeftover): string | undefined {
  switch (row.blocked) {
    case 'live-agent':
      return 'An agent on the Agents screen works here. Remove the agent from the Agents screen instead.';
    case 'open-pr':
      return 'The branch has an open pull request. Close or merge it first.';
    case 'pr-unknown':
      return "The branch is pushed and oIDE couldn't ask GitHub whether it has a pull request (install or sign in to the GitHub CLI).";
    case 'checked-out':
      return 'The main checkout, or a worktree outside oIDE’s folders, has this branch checked out.';
    case 'locked':
      return 'The worktree is locked with git worktree lock. Unlock it first.';
    default:
      return undefined;
  }
}

export function mergedLabel(row: AgentLeftover, base: string): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (!row.branch) return { text: '—', tone: 'muted' };
  if (row.merged && row.mergedBy === 'pr' && row.pr) return { text: `Merged (PR #${row.pr.number})`, tone: 'ok' };
  if (row.merged) return { text: `Merged into ${base}`, tone: 'ok' };
  const n = row.unmergedCount;
  return { text: n === 1 ? '1 commit not merged' : `${n} commits not merged`, tone: 'warn' };
}

export function folderLabel(row: AgentLeftover): string {
  if (!row.path) return 'No folder';
  if (!row.folderExists) return 'Folder missing';
  if (!row.registered) return 'Folder git no longer knows';
  return row.uncommitted ? `${row.uncommitted} uncommitted file${row.uncommitted === 1 ? '' : 's'}` : 'Worktree';
}

/** The folder a row has to remove (on disk, or registered with git and missing). */
export const hasFolder = (row: AgentLeftover): boolean => !!row.path && (row.folderExists || row.registered);

/** "Delete merged branches": merged, deletable, with no uncommitted files to lose. */
export function mergedBulk(rows: readonly AgentLeftover[]): { rows: AgentLeftover[]; skipped: number } {
  const merged = rows.filter((r) => r.branch && r.merged);
  const ok = merged.filter((r) => !r.blocked && !(r.uncommitted ?? 0));
  return { rows: ok, skipped: merged.length - ok.length };
}

/** "Remove orphan folders": folders no agent owns, deletable, with no uncommitted files to lose. Branches stay. */
export function orphanBulk(rows: readonly AgentLeftover[]): { rows: AgentLeftover[]; skipped: number } {
  const orphans = rows.filter((r) => hasFolder(r) && !r.agent);
  const ok = orphans.filter((r) => !r.blocked && !(r.uncommitted ?? 0));
  return { rows: ok, skipped: orphans.length - ok.length };
}

/** The item a row's "Delete branch" sends: the tip it shows when unmerged, consent for uncommitted files. */
export function branchItem(row: AgentLeftover): RemoveItem {
  return {
    branch: row.branch!,
    ...(row.merged ? {} : row.sha ? { confirmSha: row.sha } : {}),
    ...(row.folderExists && row.uncommitted ? { discardUncommitted: true } : {}),
  };
}

export function folderItem(row: AgentLeftover): RemoveItem {
  return { path: row.path!, ...(row.folderExists && row.uncommitted ? { discardUncommitted: true } : {}) };
}

/** A row delete that loses something (unmerged commits, uncommitted files, an archived agent's resume) asks first. */
export function needsConfirm(row: AgentLeftover, what: 'branch' | 'folder'): boolean {
  if (what === 'branch' && !row.merged) return true;
  if (hasFolder(row) && row.folderExists && (row.uncommitted ?? 0) > 0) return true;
  if (row.agent?.state === 'archived') return true;
  // A folder git no longer knows: its contents were never measured.
  if (what === 'folder' && !row.registered) return true;
  return false;
}

/** Short name for a row in lists and toasts. */
export function rowName(row: AgentLeftover): string {
  if (row.branch) return row.branch;
  const p = row.path ?? '';
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

export function summary(data: AgentLeftovers): string {
  const branches = data.rows.filter((r) => r.branch).length;
  const folders = data.rows.filter((r) => hasFolder(r)).length;
  const merged = data.rows.filter((r) => r.branch && r.merged).length;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return `${plural(branches, 'branch').replace('branchs', 'branches')} · ${plural(folders, 'folder')} · ${merged} merged${data.ready ? ` · ${data.ready} ready for the next agents` : ''}`;
}

/** Bytes as "512 B", "84.2 KB", "3.1 MB", "1.4 GB". */
export function formatSize(bytes: number, capped = false): string {
  const s = bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return capped ? `> ${s}` : s;
}
