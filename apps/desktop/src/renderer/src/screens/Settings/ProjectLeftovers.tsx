import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentLeftover, AgentLeftovers, CommandInput, Project } from '@oide/protocol';
import { Button, Dialog, cn } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { openPrPage } from '../../components/PrLink';
import { usePhone } from '../../lib/phone';
import { useRouter } from '../../stores/router';
import { toast } from '../../stores/ui';
import { timeAgo } from '../SourceControl/model';
import { LoadFailed, Rd, Row, outlineBtn } from './ui';
import {
  blockLabel,
  blockReason,
  branchItem,
  folderItem,
  folderLabel,
  formatSize,
  hasFolder,
  mergedBulk,
  mergedLabel,
  needsConfirm,
  orphanBulk,
  rowName,
  summary,
  type RemoveItem,
} from './leftoversModel';

type Action = NonNullable<CommandInput<'git.leftoverRemove'>['action']>;

interface Pending {
  title: string;
  body: ReactNode;
  confirm: string;
  items: RemoveItem[];
  action: Action;
}

const LIST_MAX = 12;
const btnBase = 'inline-flex items-center justify-center h-[26px] touch:min-h-11 px-2.5 rounded-[6px] border bg-transparent text-[12px] hover:bg-raised disabled:opacity-50 whitespace-nowrap';
const smallBtn = cn(btnBase, 'border-line-3 text-ink');
/** Unmerged branch: deleting it loses commits. Not `cn(smallBtn, …)`: `cn` does not merge, `text-ink` would win. */
const dangerBtn = cn(btnBase, 'border-bad-line text-bad');

/** What oIDE removes here without a click (the orphan sweep, ADR 0055): folders only, never a branch. */
export const AUTO_SWEEP_LINE =
  'On its own, oIDE only removes worktree folders no agent uses any more: in its worktree folders, with nothing uncommitted, no open pull request and no lock, at most once an hour, and not while Clean up worktrees is Never. Their branches stay.';

/**
 * Settings › Projects › Agent branches and worktrees: every `oide/*` branch and worktree folder of the
 * project, with its agent, last commit, merged or not, and size. Branches are never deleted on its own: each
 * delete here is a person's click, unmerged commits and uncommitted files ask first, and main checks every
 * item again (live agents and open PRs are refused there too). The one automatic delete is the orphan sweep
 * (`AUTO_SWEEP_LINE`): orphaned folders only.
 */
export function ProjectLeftovers({ project }: { project: Project }) {
  // Opened on this block (`settings { anchor: 'leftovers', projectId }`, e.g. from the orphaned-worktrees notice): show it at once.
  const [open, setOpen] = useState(() => {
    const r = useRouter.getState().route;
    return r.screen === 'settings' && r.params.anchor === 'leftovers' && r.params.projectId === project.id;
  });
  const [data, setData] = useState<AgentLeftovers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sizes, setSizes] = useState<Record<string, { bytes: number; capped: boolean } | 'failed'>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const gen = useRef(0);
  // False once unmounted: work still in flight then (a load, its size loop, a delete) must not set state.
  // In tests the jsdom window may already be gone by then, and React's setState reads `window.event`.
  const alive = useRef(true);
  useEffect(() => {
    const g = gen; // the ref object, not its value: the cleanup must bump the live counter
    alive.current = true;
    return () => {
      alive.current = false;
      g.current++; // stops a running load, size loop included
    };
  }, []);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setLoading(true);
    setError(null);
    try {
      const out = await oide.invoke('git.leftovers', { projectId: project.id });
      if (mine !== gen.current) return;
      setData(out);
      setSizes({});
      // Sizes one folder at a time, after the list: a big node_modules must not hold the list back.
      for (const r of out.rows) {
        if (!r.path || !r.folderExists) continue;
        const path = r.path;
        try {
          const s = await oide.invoke('git.leftoverSize', { projectId: project.id, path });
          if (mine !== gen.current) return;
          setSizes((m) => ({ ...m, [r.key]: { bytes: s.bytes, capped: s.capped } }));
        } catch {
          if (mine !== gen.current) return;
          setSizes((m) => ({ ...m, [r.key]: 'failed' }));
        }
      }
    } catch (err) {
      if (mine === gen.current) setError(ipcErrorMessage(err));
    } finally {
      if (mine === gen.current) setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    if (open) void load();
    else gen.current++;
  }, [open, load]);

  const run = async (items: RemoveItem[], action: Action) => {
    setBusy(true);
    try {
      const { results } = await oide.invoke('git.leftoverRemove', { projectId: project.id, items, action });
      const branches = results.filter((r) => r.deletedBranch).length;
      const folders = results.filter((r) => r.removedFolder).length;
      const failed = results.filter((r) => !r.ok);
      const done = [branches ? `deleted ${branches} branch${branches === 1 ? '' : 'es'}` : '', folders ? `removed ${folders} folder${folders === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
      if (done) toast(`${project.name}: ${done}.`, 'success');
      if (failed.length) toast(`${failed.length === 1 ? 'One item was' : `${failed.length} items were`} not deleted: ${failed[0]!.error ?? 'unknown error'}`, 'error');
    } catch (err) {
      toast(`Could not clean up: ${ipcErrorMessage(err)}`, 'error');
    } finally {
      if (alive.current) {
        setBusy(false);
        setPending(null);
        void load();
      }
    }
  };

  const askRow = (row: AgentLeftover, what: 'branch' | 'folder') => {
    const item = what === 'branch' ? branchItem(row) : folderItem(row);
    if (!needsConfirm(row, what)) return void run([item], 'row');
    const lines: ReactNode[] = [];
    if (what === 'branch' && !row.merged) {
      lines.push(
        <div key="commits">
          <p className="m-0 mb-1.5">
            {row.unmergedCount === 1 ? 'This commit is' : `These ${row.unmergedCount} commits are`} not on {data?.base ?? 'the default branch'} and will be lost:
          </p>
          <ul className="m-0 pl-0 list-none flex flex-col gap-1 max-h-[180px] overflow-auto">
            {row.unmergedCommits.map((c) => (
              <li key={c.sha} className="flex gap-2 min-w-0">
                <span className="font-mono text-[11.5px] text-ink-3 shrink-0">{c.sha.slice(0, 7)}</span>
                <span className="truncate text-ink-2">{c.subject}</span>
              </li>
            ))}
          </ul>
          {row.unmergedCount > row.unmergedCommits.length && <p className="m-0 mt-1 text-ink-3">and {row.unmergedCount - row.unmergedCommits.length} more.</p>}
        </div>,
      );
    }
    if (row.folderExists && (row.uncommitted ?? 0) > 0) {
      lines.push(
        <p key="dirty" className="m-0">
          The folder has {row.uncommitted} file{row.uncommitted === 1 ? '' : 's'} with uncommitted changes. They are deleted too.
        </p>,
      );
    }
    if (what === 'folder' && !row.registered) lines.push(<p key="stray" className="m-0">Git no longer knows this folder. Everything in it is deleted.</p>);
    if (row.agent?.state === 'archived') lines.push(<p key="archived" className="m-0">The archived agent “{row.agent.title}” can't be resumed afterwards.</p>);
    if (what === 'folder' && row.branch) lines.push(<p key="keeps" className="m-0 text-ink-3">The branch {row.branch} stays.</p>);
    setPending({
      title: what === 'branch' ? `Delete ${row.branch}?` : `Remove the folder of ${rowName(row)}?`,
      body: <div className="flex flex-col gap-2.5">{lines}</div>,
      confirm: what === 'branch' ? (row.merged ? 'Delete branch' : row.unmergedCount === 1 ? 'Delete branch and 1 commit' : `Delete branch and ${row.unmergedCount} commits`) : 'Remove folder',
      items: [item],
      action: 'row',
    });
  };

  const askBulk = (kind: 'merged' | 'orphan-folders') => {
    if (!data) return;
    const pick = kind === 'merged' ? mergedBulk(data.rows) : orphanBulk(data.rows);
    if (!pick.rows.length) return;
    const folders = kind === 'merged' ? pick.rows.filter(hasFolder).length : pick.rows.length;
    const names = pick.rows.slice(0, LIST_MAX).map(rowName);
    setPending({
      title: kind === 'merged' ? `Delete ${pick.rows.length} merged branch${pick.rows.length === 1 ? '' : 'es'}?` : `Remove ${pick.rows.length} orphan folder${pick.rows.length === 1 ? '' : 's'}?`,
      body: (
        <div className="flex flex-col gap-2.5">
          <p className="m-0">
            {kind === 'merged'
              ? `Their commits are already on ${data.base}, so nothing is lost.${folders ? ` ${folders} worktree folder${folders === 1 ? ' goes' : 's go'} with them.` : ''}`
              : 'Folders no agent owns. Their branches stay.'}
          </p>
          <ul className="m-0 pl-0 list-none flex flex-col gap-0.5 max-h-[180px] overflow-auto font-mono text-[11.5px] text-ink-2">
            {names.map((n, i) => (
              <li key={`${n}-${i}`} className="truncate">
                {n}
              </li>
            ))}
          </ul>
          {pick.rows.length > LIST_MAX && <p className="m-0 text-ink-3">and {pick.rows.length - LIST_MAX} more.</p>}
          {pick.skipped > 0 && (
            <p className="m-0 text-ink-3">
              {pick.skipped} more {pick.skipped === 1 ? 'is' : 'are'} left alone: a live agent, an open pull request or uncommitted files. Delete those one by one.
            </p>
          )}
        </div>
      ),
      confirm: kind === 'merged' ? 'Delete merged branches' : 'Remove folders',
      items: pick.rows.map((r) => (kind === 'merged' ? { branch: r.branch! } : { path: r.path! })),
      action: kind,
    });
  };

  const phone = usePhone();
  const merged = data ? mergedBulk(data.rows).rows.length : 0;
  const orphans = data ? orphanBulk(data.rows).rows.length : 0;

  return (
    <>
      <Row
        title="Agent branches and worktrees"
        desc={
          <>
            Every <span className="font-mono">oide/*</span> branch and worktree folder of this project, with its agent.
          </>
        }
        info={
          <>
            Every <span className="font-mono">oide/*</span> branch and worktree folder of this project, with its agent. oIDE never deletes a branch on its own; branches with a live agent or an open pull
            request can't be deleted here. {AUTO_SWEEP_LINE}
          </>
        }
      >
        {({ titleId }) => (
          <button type="button" className={outlineBtn} aria-expanded={open} aria-describedby={titleId} onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide' : 'Show'}
          </button>
        )}
      </Row>
      {open && (
        <div className="py-3 border-b border-line-6 flex flex-col gap-3" aria-busy={loading}>
          {error ? (
            <LoadFailed what="the branches and worktrees" error={error} onRetry={() => void load()} />
          ) : !data ? (
            <Rd>Reading branches and worktree folders…</Rd>
          ) : (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <Rd className="flex-1 min-w-[200px] phone:basis-full">{summary(data)}</Rd>
                <button type="button" className={outlineBtn} disabled={busy || merged === 0} onClick={() => askBulk('merged')}>
                  Delete merged branches{merged ? ` (${merged})` : ''}
                </button>
                <button type="button" className={outlineBtn} disabled={busy || orphans === 0} onClick={() => askBulk('orphan-folders')}>
                  Remove orphan folders{orphans ? ` (${orphans})` : ''}
                </button>
                <button type="button" className={outlineBtn} disabled={loading || busy} onClick={() => void load()}>
                  {loading ? 'Reading…' : 'Refresh'}
                </button>
              </div>
              <Rd>{AUTO_SWEEP_LINE}</Rd>
              {data.prs !== 'checked' && data.prs !== 'no-remote' && (
                <Rd className="text-warn">
                  {data.prs === 'unavailable'
                    ? 'The GitHub CLI (gh) is not installed or not signed in, so oIDE could not check for pull requests. Pushed branches stay until it can.'
                    : 'oIDE could not read the pull requests from GitHub. Pushed branches stay until it can.'}
                </Rd>
              )}
              {data.rows.length === 0 ? (
                <Rd>No agent branches or worktree folders. Nothing to clean up.</Rd>
              ) : phone ? (
                <ul aria-label={`Agent branches and worktrees of ${project.name}`} className="m-0 p-0 list-none flex flex-col gap-2">
                  {data.rows.map((row) => (
                    <LeftoverCard key={row.key} row={row} base={data.base} size={sizes[row.key]} busy={busy} onDelete={askRow} />
                  ))}
                </ul>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[12.5px]">
                    <thead>
                      <tr className="text-left text-[11px] uppercase tracking-[0.06em] text-ink-3 whitespace-nowrap">
                        <th className="font-semibold py-1.5 pr-3">Branch / folder</th>
                        <th className="font-semibold py-1.5 pr-3">Agent</th>
                        <th className="font-semibold py-1.5 pr-3">Last commit</th>
                        <th className="font-semibold py-1.5 pr-3">Merged</th>
                        <th className="font-semibold py-1.5 pr-3 text-right">Size</th>
                        <th className="font-semibold py-1.5">
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((row) => (
                        <LeftoverRow key={row.key} row={row} base={data.base} size={sizes[row.key]} busy={busy} onDelete={askRow} />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}
      <Dialog
        open={!!pending}
        onClose={() => !busy && setPending(null)}
        dismissOnScrim={!busy}
        width={480}
        title={pending?.title ?? ''}
        description={project.name}
        footer={
          <>
            <Button variant="secondary" size={32} disabled={busy} onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button variant="danger" size={32} disabled={busy} onClick={() => pending && void run(pending.items, pending.action)}>
              {busy ? 'Deleting…' : pending?.confirm}
            </Button>
          </>
        }
      >
        <div className="text-[12.5px] text-ink-2 leading-[1.5]">{pending?.body}</div>
      </Dialog>
    </>
  );
}

interface LeftoverProps {
  row: AgentLeftover;
  base: string;
  size: { bytes: number; capped: boolean } | 'failed' | undefined;
  busy: boolean;
  onDelete(row: AgentLeftover, what: 'branch' | 'folder'): void;
}

function LeftoverRow({ row, base, size, busy, onDelete }: LeftoverProps) {
  const m = mergedLabel(row, base);
  return (
    <tr className="border-t border-line-6 align-top">
      <td className="py-2 pr-3 min-w-[160px]">
        <LeftoverName row={row} />
      </td>
      <td className="py-2 pr-3">
        {row.agent ? (
          <>
            <div className="text-ink-2 truncate max-w-[160px]" title={row.agent.title}>
              {row.agent.title}
            </div>
            <div className="text-[11.5px] text-ink-3">{agentState(row.agent)}</div>
          </>
        ) : (
          <span className="text-ink-3">No agent</span>
        )}
      </td>
      <td className="py-2 pr-3 whitespace-nowrap text-ink-2" title={row.lastCommitAt ? new Date(row.lastCommitAt).toLocaleString() : undefined}>
        {row.lastCommitAt ? timeAgo(row.lastCommitAt) : '—'}
      </td>
      <td className={cn('py-2 pr-3 whitespace-nowrap', TONE[m.tone])}>{m.text}</td>
      <td className="py-2 pr-3 whitespace-nowrap text-right text-ink-2 tabular-nums">
        <LeftoverSize row={row} size={size} />
      </td>
      <td className="py-2">
        {blockLabel(row) ? (
          <span className="text-[12px] text-ink-3 whitespace-nowrap" title={blockReason(row)}>
            <BlockedBy row={row} />
            <span className="sr-only">: {blockReason(row)}</span>
          </span>
        ) : (
          <div className="flex flex-col items-stretch gap-1.5 w-[112px] ml-auto">
            <DeleteButtons row={row} busy={busy} onDelete={onDelete} />
          </div>
        )}
      </td>
    </tr>
  );
}

/** The same row on a phone, where six columns do not fit: its size beside its name, its delete below, and nothing kept in a tooltip. */
function LeftoverCard({ row, base, size, busy, onDelete }: LeftoverProps) {
  const m = mergedLabel(row, base);
  return (
    <li className="flex flex-col gap-2 p-2.5 rounded-md border border-line-3 bg-panel text-[12.5px]">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <LeftoverName row={row} />
        </div>
        <span className="shrink-0 text-ink-2 tabular-nums">
          <span className="sr-only">Size: </span>
          <LeftoverSize row={row} size={size} />
        </span>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-ink-3">
        <span className="min-w-0 wrap-anywhere">{row.agent ? `${row.agent.title} · ${agentState(row.agent)}` : 'No agent'}</span>
        {row.lastCommitAt && <span>Last commit {timeAgo(row.lastCommitAt)}</span>}
        {row.branch && <span className={TONE[m.tone]}>{m.text}</span>}
      </div>
      {blockLabel(row) ? (
        <span className="text-[12px] text-ink-3 leading-[1.45]">
          <BlockedBy row={row} />: {blockReason(row)}
        </span>
      ) : (
        <div className="flex flex-wrap gap-2 *:flex-1">
          <DeleteButtons row={row} busy={busy} onDelete={onDelete} />
        </div>
      )}
    </li>
  );
}

const TONE = { ok: 'text-ok', warn: 'text-warn', muted: 'text-ink-3' } as const;
const agentState = (agent: NonNullable<AgentLeftover['agent']>) => (agent.state === 'live' ? 'On the Agents screen' : 'Archived');

function LeftoverName({ row }: Pick<LeftoverProps, 'row'>) {
  return (
    <>
      <div className="font-mono text-[12px] text-ink [overflow-wrap:anywhere]" title={row.path}>
        {/* Break after "/" and "-" rather than mid-word. */}
        {rowName(row).split(/(?<=[-/])/).flatMap((part, i) => (i > 0 ? [<wbr key={i} />, part] : [part]))}
      </div>
      <div className={cn('text-[11.5px]', row.folderExists && row.uncommitted ? 'text-warn' : 'text-ink-3')}>{folderLabel(row)}</div>
    </>
  );
}

function LeftoverSize({ row, size }: Pick<LeftoverProps, 'row' | 'size'>) {
  if (row.path && row.folderExists && size !== undefined && size !== 'failed') return <>{formatSize(size.bytes, size.capped)}</>;
  return <span className="text-ink-3">{!row.path || !row.folderExists ? '—' : size === undefined ? '…' : '?'}</span>;
}

/** Why it cannot be deleted here; an open pull request is a link to it. */
function BlockedBy({ row }: Pick<LeftoverProps, 'row'>) {
  const url = row.blocked === 'open-pr' ? row.pr?.url : undefined;
  if (!url) return <>{blockLabel(row)}</>;
  return (
    <a
      href={url}
      className="text-link no-underline hover:underline"
      onClick={(e) => {
        e.preventDefault();
        openPrPage(url);
      }}
    >
      {blockLabel(row)}
    </a>
  );
}

function DeleteButtons({ row, busy, onDelete }: Pick<LeftoverProps, 'row' | 'busy' | 'onDelete'>) {
  const name = rowName(row);
  return (
    <>
      {row.branch && hasFolder(row) && (
        <button type="button" className={smallBtn} disabled={busy} aria-label={`Remove the folder of ${name}, keep the branch`} onClick={() => onDelete(row, 'folder')}>
          Remove folder
        </button>
      )}
      {row.branch ? (
        <button type="button" className={row.merged ? smallBtn : dangerBtn} disabled={busy} aria-label={`Delete branch ${name}`} onClick={() => onDelete(row, 'branch')}>
          Delete branch
        </button>
      ) : (
        hasFolder(row) && (
          <button type="button" className={smallBtn} disabled={busy} aria-label={`Remove folder ${name}`} onClick={() => onDelete(row, 'folder')}>
            Remove folder
          </button>
        )
      )}
    </>
  );
}
