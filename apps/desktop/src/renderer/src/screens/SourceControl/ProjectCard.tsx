import { useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Button, Dialog, Icon, LinkButton, Menu, Spinner, buttonClass, cn, useContextMenu, type ContextMenuEntry, type MenuItem } from '@oide/ui';
import type { AgentSummary, OverlapWarning, Project, WorktreeInfo } from '@oide/protocol';
import { openPrPage } from '../../components/PrLink';
import { OnceTip } from '../../components/OnceTip';
import { trackContextMenuOpened } from '../../lib/telemetry';
import { navigate } from '../../stores/router';
import { toast } from '../../stores/ui';
import { BranchDialog } from './BranchDialog';
import { CommitDialog } from './CommitDialog';
import { openDiverged } from './DivergedDialog';
import { RevertDialog } from './RevertDialog';
import { reconcile, removeWorktree, revealFolder, runSync } from './actions';
import type { ProjectGit } from './gitStore';
import { MINUS, baseLabel, commitAuthor, displayPath, localChangesLabel, prView, statusView, syncView, timeAgo } from './model';

const SECTION_LABEL = 'text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3';

export interface ProjectCardProps {
  project: Project;
  git: ProjectGit;
  agents: Record<string, AgentSummary>;
  open: boolean;
  onToggle: () => void;
  logOpen: boolean;
  onToggleLog: () => void;
}

/** One project on Source control (canvas: a 12px-radius panel per repository). */
export function ProjectCard({ project, git, agents, open, onToggle, logOpen, onToggleLog }: ProjectCardProps) {
  const [commitOpen, setCommitOpen] = useState(false);
  const [revertOpen, setRevertOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const sync = git.sync ? syncView(git.sync) : undefined;
  const dirty = git.sync?.dirtyFiles ?? [];
  const branch = git.sync?.branch ?? 'main';
  const bodyId = `scm-${project.id}-body`;
  const logId = `scm-${project.id}-log`;
  const showPr = git.prAvailable !== false;

  const doSync = async () => {
    if (!sync) return;
    setBusy(true);
    await runSync(project.id, sync.action);
    setBusy(false);
  };

  return (
    <section aria-label={project.name} className="flex flex-col border border-line-2 rounded-xl bg-panel overflow-hidden shrink-0">
      <div className="flex items-center gap-2.5 px-3.5 py-3 flex-wrap">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          className="flex items-center gap-2 border-0 bg-transparent text-ink p-0 text-[14px] font-semibold cursor-pointer touch:min-h-11 phone:w-full phone:text-left phone:wrap-anywhere"
        >
          <span aria-hidden="true" className="text-ink-3 text-[11px] w-2.5">
            {open ? '▾' : '▸'}
          </span>
          <Icon name="folder" size={16} className="text-ink-3" />
          <span className="min-w-0">{project.name}</span>
        </button>
        <span className="font-mono text-[11.5px] text-ink-3 truncate min-w-0 phone:w-full phone:-mt-3 phone:whitespace-normal phone:wrap-anywhere" title={project.path}>
          {displayPath(project.path)}
        </span>
        <div className="flex-1 phone:hidden" />
        {git.loading && !git.loadedAt && <Spinner size={12} label={`Loading ${project.name}`} />}
        {/* The branch chip switches the main checkout's branch (local, remote or a new one). */}
        <button
          type="button"
          onClick={() => setBranchOpen(true)}
          disabled={!git.sync}
          aria-haspopup="dialog"
          aria-label={`Switch branch in ${project.name}, now on ${branch}`}
          title="Switch branch"
          className="flex items-center gap-1 font-mono text-[11.5px] px-2 py-0.5 rounded-sm bg-selected text-ink-2 border border-transparent cursor-pointer hover:border-line-3 hover:text-ink focus-visible:border-accent focus-visible:outline-none disabled:cursor-default disabled:hover:border-transparent disabled:hover:text-ink-2 max-w-[260px] touch:min-h-11 phone:max-w-full phone:text-left"
        >
          <Icon name="branch" size={12} className="text-ink-3 shrink-0" />
          <span className="truncate phone:whitespace-normal phone:wrap-anywhere">{branch}</span>
          <span aria-hidden="true" className="text-ink-3 text-[10px]">
            ▾
          </span>
        </button>
        {sync ? (
          <>
            <span className="text-[12px]" style={{ color: sync.color }}>
              {sync.label}
            </span>
            <Button
              variant="secondary"
              size={28}
              disabled={busy}
              onClick={() => void doSync()}
              aria-label={sync.diverged ? `Rebase or merge ${branch} in ${project.name}` : `${sync.action} ${project.name}`}
              aria-haspopup={sync.diverged ? 'dialog' : undefined}
              title={sync.diverged ? `${branch} and its upstream have diverged. Rebase your commits on top, or merge.` : undefined}
            >
              {busy ? `${sync.action === 'Fetch' ? 'Fetching' : sync.action === 'Pull' ? 'Pulling' : 'Pushing'}…` : sync.diverged ? 'Pull…' : sync.action}
            </Button>
            {/* Diverged: a plain push would be rejected (non-fast-forward), so Push opens the same
                rebase-or-merge dialog with "Push when done" ticked. */}
            {sync.diverged && (
              <Button
                variant="secondary"
                size={28}
                disabled={busy}
                onClick={() => openDiverged(project.id)}
                aria-label={`Push ${branch} in ${project.name}`}
                aria-haspopup="dialog"
                title={`${branch} is behind its upstream, so a push would be rejected. Rebase or merge first, then push.`}
              >
                Push…
              </Button>
            )}
          </>
        ) : (
          git.loadedAt && <span className="text-[12px] text-ink-3">{git.error ? 'Git status unavailable' : 'No sync state yet'}</span>
        )}
        <LinkButton
          href="#files"
          variant="secondary"
          size={28}
          aria-label={`Files in ${project.name}`}
          onClick={(e) => {
            e.preventDefault();
            navigate('files', { root: project.path });
          }}
        >
          Files
        </LinkButton>
      </div>

      {open && (
        <div id={bodyId} className="flex flex-col">
          {git.error && (
            <div role="alert" className="px-3.5 py-2.5 border-t border-line-6 text-[12px] text-bad">
              {git.error}
            </div>
          )}
          {dirty.length > 0 && (
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-t border-line-6 flex-wrap">
              <span aria-hidden="true" className="w-2 h-2 rounded-full border-[1.5px] border-ink-2 box-border shrink-0" />
              <span className="flex-1 min-w-[220px] phone:min-w-0 phone:basis-[calc(100%-20px)] phone:wrap-anywhere">
                <b className="font-semibold">Your changes on {branch}</b> <span className="text-ink-3 text-[12px]">· {localChangesLabel(dirty)}</span>
              </span>
              <Button variant="secondary" size={28} onClick={() => setRevertOpen(true)} aria-haspopup="dialog" aria-label={`Revert changes on ${branch} in ${project.name}`}>
                Revert…
              </Button>
              <Button variant="secondary" size={28} onClick={() => setCommitOpen(true)} aria-haspopup="dialog">
                Commit…
              </Button>
            </div>
          )}

          {/* Until the first load answers, say so instead of "0" / "No commits yet" (m2). */}
          <div className={`px-3.5 pt-2 pb-1 border-t border-line-6 ${SECTION_LABEL}`}>Agent worktrees{git.loadedAt ? ` · ${git.worktrees.length}` : ''}</div>
          {!git.loadedAt && <div className="px-3.5 py-2.5 border-t border-[#1A1E24] text-[12px] text-ink-3">Loading agent worktrees…</div>}
          {git.worktrees.length === 0 && git.loadedAt && (
            <div className="px-3.5 py-2.5 border-t border-[#1A1E24] text-[12px] text-ink-3">No agents are working in this project.</div>
          )}
          <ul className="list-none m-0 p-0 flex flex-col">
            {git.worktrees.map((w) => (
              <WorktreeRow key={w.path} w={w} agent={w.agentId ? agents[w.agentId] : undefined} agents={agents} overlaps={git.overlaps} showPr={showPr} />
            ))}
          </ul>

          <button
            type="button"
            onClick={onToggleLog}
            aria-expanded={logOpen}
            aria-controls={logId}
            className="flex items-center gap-1.5 px-3.5 py-[9px] border-0 border-t border-solid border-line-6 bg-transparent text-ink-3 text-[12px] text-left cursor-pointer hover:text-ink touch:min-h-11 phone:wrap-anywhere"
          >
            <span aria-hidden="true" className="text-[11px] w-2.5">
              {logOpen ? '▾' : '▸'}
            </span>
            Recent commits on {branch}
          </button>
          {logOpen && (
            <ol id={logId} className="list-none m-0 flex flex-col pt-0 pr-3.5 pb-2.5 pl-[30px]">
              {git.log.length === 0 && <li className="py-[5px] text-[12px] text-ink-3">{git.loadedAt ? 'No commits yet.' : 'Loading commits…'}</li>}
              {git.log.map((c) => (
                <li key={c.sha} className="flex items-center gap-2.5 py-[5px] text-[12px] text-ink-2 flex-wrap">
                  <span className="font-mono text-ink-3 text-[11px]">{c.sha.slice(0, 7)}</span>
                  <span className="flex-1 min-w-[200px] phone:wrap-anywhere">{c.message}</span>
                  <span className="text-ink-3">
                    {commitAuthor(c)} · <time dateTime={new Date(c.ts).toISOString()}>{timeAgo(c.ts)}</time>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <CommitDialog
        open={commitOpen}
        onClose={() => setCommitOpen(false)}
        projectId={project.id}
        projectName={project.name}
        branch={branch}
        files={dirty}
      />
      <BranchDialog
        open={branchOpen}
        onClose={() => setBranchOpen(false)}
        projectId={project.id}
        projectName={project.name}
        branch={branch}
        dirty={dirty.length}
      />
      <RevertDialog
        open={revertOpen}
        onClose={() => setRevertOpen(false)}
        projectId={project.id}
        projectName={project.name}
        branch={branch}
        files={dirty}
      />
    </section>
  );
}

function WorktreeRow({
  w,
  agent,
  agents,
  overlaps,
  showPr,
}: {
  w: WorktreeInfo;
  agent: AgentSummary | undefined;
  agents: Record<string, AgentSummary>;
  overlaps: OverlapWarning[];
  showPr: boolean;
}) {
  const [confirm, setConfirm] = useState(false);
  const status = statusView(agent?.status, w.orphaned);
  const pr = prView(w.pr, agent?.status);
  const ready = agent?.status === 'ready-for-review';
  const name = agent?.title ?? w.branch;
  const diff = w.diff ?? agent?.diff;
  const overlap = w.agentId ? overlaps.find((o) => o.agentIds.includes(w.agentId!)) : undefined;
  const otherId = overlap?.agentIds.find((id) => id !== w.agentId);
  const actionsRef = useRef<HTMLDivElement>(null);

  const menu = useContextMenu({ onOpen: (via) => trackContextMenuOpened('source_control_worktree', via) });

  // One list for the right-click menu and the ··· menu, so both offer the same actions in the same order.
  const agentEntries: ContextMenuEntry[] = [];
  if (w.agentId) agentEntries.push({ id: 'review', label: 'Review', icon: 'eye', onSelect: () => navigate('review', { agentId: w.agentId! }) });
  if (agent) agentEntries.push({ id: 'focus', label: 'Open in Focus', icon: 'agents', onSelect: () => navigate('focus', { agentId: agent.id }) });
  if (agentEntries.length) agentEntries.push({ id: 'sep-agent', separator: true });
  const entries: ContextMenuEntry[] = [
    ...agentEntries,
    { id: 'copy-branch', label: 'Copy branch name', icon: 'copy', onSelect: () => copyText(w.branch, 'branch name') },
    { id: 'copy-path', label: 'Copy worktree path', icon: 'copy', onSelect: () => copyText(w.path, 'worktree path') },
    { id: 'files', label: 'Open in Files', icon: 'file', disabled: w.orphaned, onSelect: () => navigate('files', { root: w.path }) },
    { id: 'open', label: 'Open folder', icon: 'folder', onSelect: () => void revealFolder(w.path), disabled: w.orphaned },
    { id: 'sep-git', separator: true },
    {
      id: 'reconcile',
      label: overlap ? `Reconcile with ${(otherId && agents[otherId]?.title) ?? 'the other worktree'}` : 'Reconcile (no overlap)',
      icon: 'branch',
      disabled: !overlap,
      onSelect: () => overlap && void reconcile(overlap),
    },
    { id: 'remove', label: 'Remove worktree…', icon: 'trash', danger: true, onSelect: () => setConfirm(true) },
  ];
  // The ··· dropdown has no separators.
  const items = entries.filter((e): e is MenuItem => !('separator' in e));
  // React events bubble out of portals: a right click or Shift+F10 inside the ··· list, this menu or
  // the confirm dialog must not (re)open the row menu, so only events from the row itself count.
  const bound = menu.bind();
  const onRow = (e: MouseEvent | KeyboardEvent) => e.currentTarget.contains(e.target as Node);
  const rowMenu = {
    onContextMenu: (e: MouseEvent) => onRow(e) && bound.onContextMenu(e),
    onKeyDown: (e: KeyboardEvent) => onRow(e) && bound.onKeyDown(e),
  };

  return (
    // A fixed grid (one row at any width): the name column takes what is left and truncates;
    // the status, diff and PR columns narrow below 1280px instead of pushing Review onto a new line.
    // On a phone it wraps and cuts nothing: name and status; branch; changes and PR; Review and ···. What fits shares a line.
    <li
      {...rowMenu}
      className={cn(
        menu.open && 'bg-selected',
        'grid items-center gap-x-3 max-[1279px]:gap-x-2.5 px-3.5 py-[9px] border-t border-[#1A1E24]',
        showPr
          ? 'grid-cols-[8px_minmax(0,1fr)_120px_130px_110px_auto] max-[1279px]:grid-cols-[8px_minmax(0,1fr)_100px_118px_84px_auto]'
          : 'grid-cols-[8px_minmax(0,1fr)_120px_130px_auto] max-[1279px]:grid-cols-[8px_minmax(0,1fr)_100px_118px_auto]',
        'phone:relative phone:flex phone:flex-wrap phone:gap-y-1.5 phone:pl-[34px] phone:py-3',
      )}
    >
      <span aria-hidden="true" className="w-2 h-2 rounded-full shrink-0 phone:absolute phone:left-3.5 phone:top-4" style={{ background: status.color }} />
      <div className="min-w-0 flex flex-col gap-0.5 phone:contents">
        {agent ? (
          <a
            href={`#focus/${agent.id}`}
            className="text-ink no-underline font-medium hover:text-link-hover truncate phone:flex-auto phone:max-w-full phone:whitespace-normal phone:overflow-visible phone:wrap-anywhere touch:relative touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-3.5"
            title={name}
            onClick={(e) => {
              e.preventDefault();
              navigate('focus', { agentId: agent.id });
            }}
          >
            {name}
          </a>
        ) : (
          <span className="text-ink font-medium truncate phone:flex-auto phone:max-w-full phone:whitespace-normal phone:wrap-anywhere" title={name}>{name}</span>
        )}
        <span className="font-mono text-[11px] text-ink-3 truncate phone:order-1 phone:w-full phone:whitespace-normal phone:wrap-anywhere" title={`${w.branch} · ${baseLabel(w)}`}>
          {w.branch} · {baseLabel(w)}
        </span>
      </div>
      <span className="text-[12px] truncate" style={{ color: status.color }} title={status.label}>
        {status.label}
      </span>
      <span className="font-mono text-[11.5px] text-ink-3 whitespace-nowrap overflow-hidden phone:order-1">
        {diff ? (
          <>
            {diff.files} {diff.files === 1 ? 'file' : 'files'}
            {(diff.additions > 0 || diff.deletions > 0) && ' · '}
            {diff.additions > 0 && <span className="text-ok">+{diff.additions}</span>}{' '}
            {diff.deletions > 0 && (
              <span className="text-bad">
                {MINUS}
                {diff.deletions}
              </span>
            )}
          </>
        ) : (
          'no changes'
        )}
      </span>
      {showPr && (
        <span className="text-[12px] truncate phone:order-1" style={{ color: pr.color }}>
          {w.pr?.url ? (
            <a href={w.pr.url} style={{ color: pr.color }} className="no-underline hover:underline" onClick={(e) => (e.preventDefault(), openPrPage(w.pr!.url!))}>
              {pr.label}
            </a>
          ) : (
            pr.label
          )}
        </span>
      )}
      <div ref={actionsRef} className="flex gap-1.5 justify-self-end phone:order-1 phone:ml-auto">
        {w.agentId ? (
          <LinkButton
            href={`#review/${w.agentId}`}
            variant="secondary"
            size={28}
            aria-label={`Review ${name}`}
            className={ready ? 'border-review! text-review! hover:bg-review-bg' : undefined}
            onClick={(e) => {
              e.preventDefault();
              navigate('review', { agentId: w.agentId! });
            }}
          >
            Review
          </LinkButton>
        ) : (
          <button type="button" disabled className={buttonClass('secondary', 28)}>
            Review
          </button>
        )}
        <Menu label={`More actions for ${name}`} trigger={<span aria-hidden="true">···</span>} items={items} align="end" portal triggerClassName="touch:justify-center" />
      </div>
      <OnceTip id="source-control.worktrees" byTouch="Each row is an agent's own branch in its own folder. Review shows what it changed; ··· copies its branch or path, opens the folder, or removes the worktree once you no longer need it." anchorRef={actionsRef} when={!!w.agentId && !w.orphaned} placement="left" title="One worktree per agent">
        Each row is an agent's own branch in its own folder. Review shows what it changed; right-click or ··· to copy its
        branch or path, open the folder, or remove the worktree once you no longer need it.
      </OnceTip>
      {menu.menu(entries, `Actions for ${name}`)}
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Remove this worktree?"
        description={
          <>
            Deletes <span className="font-mono">{w.branch}</span>'s folder{agent ? ` and stops "${agent.title}"` : ''}. Commits that were not merged stay on the
            branch only until it is cleaned up.
          </>
        }
        footer={
          <>
            <Button variant="secondary" size={32} onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size={32}
              onClick={() => {
                setConfirm(false);
                void removeWorktree(w.projectId, w.orphaned ? undefined : w.agentId);
              }}
            >
              Remove worktree
            </Button>
          </>
        }
      />
    </li>
  );
}

function copyText(value: string, what: string): void {
  void (navigator.clipboard?.writeText(value) ?? Promise.reject(new Error('no clipboard'))).then(
    () => toast(`Copied ${what}`, 'success', { key: 'scm-worktree-copy' }),
    () => toast(`Could not copy the ${what}`, 'error', { key: 'scm-worktree-copy' }),
  );
}
