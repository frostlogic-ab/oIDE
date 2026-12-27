import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Dialog, Icon, Spinner, TextField, cn, isTouch } from '@oide/ui';
import { GitRef, type BranchList, type BranchSource } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { toast } from '../../stores/ui';
import { useGit } from './gitStore';

/** Agent branches (`oide/*`) live in their own group: they are usually checked out in an agent's worktree. */
const AGENT_PREFIX = 'oide/';

export interface BranchRow {
  /** What `git.switchBranch` gets: a local name, or `origin/x` for a remote one. */
  ref: string;
  label: string;
  source: BranchSource;
  current?: boolean;
  /** Why it can't be picked (checked out elsewhere). */
  blocked?: string;
  upstream?: string;
}

/** The dialog's groups for a filter: local branches, remote-only branches, agent branches. */
export function branchGroups(list: BranchList | undefined, query: string): Array<{ title: string; rows: BranchRow[] }> {
  if (!list) return [];
  const q = query.trim().toLowerCase();
  const match = (name: string) => !q || name.toLowerCase().includes(q);
  const local = list.local.filter((b) => match(b.name));
  const row = (b: BranchList['local'][number]): BranchRow => ({
    ref: b.name,
    label: b.name,
    source: 'local',
    ...(b.current ? { current: true } : {}),
    ...(b.worktree ? { blocked: `Checked out in another worktree: ${b.worktree}` } : {}),
    ...(b.upstream ? { upstream: b.upstream } : {}),
  });
  // The current branch first, then the rest newest first (as listed).
  const byCurrent = (a: BranchRow, b: BranchRow) => Number(!!b.current) - Number(!!a.current);
  return [
    { title: 'Branches', rows: local.filter((b) => !b.name.startsWith(AGENT_PREFIX)).map(row).sort(byCurrent) },
    { title: 'Remote branches', rows: list.remote.filter((b) => match(b.name)).map((b) => ({ ref: b.name, label: b.name, source: 'remote' as const })) },
    { title: 'Agent branches', rows: local.filter((b) => b.name.startsWith(AGENT_PREFIX)).map(row).sort(byCurrent) },
  ].filter((g) => g.rows.length > 0);
}

/** The branch "Create branch" would make from what was typed (spaces become dashes), or undefined. */
export function newBranchName(query: string, list: BranchList | undefined): string | undefined {
  const name = query.trim().replace(/\s+/g, '-');
  if (!name || !GitRef.safeParse(name).success || /[~^:{}@]|\/$|\.lock$|\.$|\/\./.test(name)) return undefined;
  if (list?.local.some((b) => b.name === name)) return undefined;
  return name;
}

/**
 * Switch branch: the branch chip on a Source control project card. Pick a local branch, a remote one
 * (checked out as a local branch tracking it) or type a new name → `git.switchBranch`. Uncommitted
 * changes come along, as in git; when they clash, nothing changes and git's reason shows here.
 */
export function BranchDialog({
  open,
  onClose,
  projectId,
  projectName,
  branch,
  dirty,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  projectName: string;
  branch: string;
  dirty: number;
}) {
  const [list, setList] = useState<BranchList>();
  const [loadError, setLoadError] = useState<string>();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setQuery('');
    setError(undefined);
    setLoadError(undefined);
    setList(undefined);
    oide
      .invoke('git.branches', { projectId })
      .then((l) => live && setList(l))
      .catch((err: unknown) => live && setLoadError(ipcErrorMessage(err)));
    return () => {
      live = false;
    };
  }, [open, projectId]);

  const groups = branchGroups(list, query);
  const create = list ? newBranchName(query, list) : undefined;
  const pickable = groups.flatMap((g) => g.rows).filter((r) => !r.current && !r.blocked);

  const pick = async (ref: string, source: BranchSource) => {
    if (busy) return;
    setBusy(ref);
    setError(undefined);
    try {
      const sync = await oide.invoke('git.switchBranch', { projectId, branch: ref, source });
      useGit.getState().patch(projectId, { sync });
      toast(source === 'new' ? `Created and switched to ${sync.branch}` : `Switched to ${sync.branch}`, 'success');
      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(undefined);
      void useGit.getState().load(projectId);
    }
  };

  // Enter in the filter takes the only match, or creates the typed branch when nothing else matches.
  const onEnter = () => {
    const exact = pickable.find((r) => r.label === query.trim());
    const only = pickable.length === 1 ? pickable[0] : undefined;
    const target = exact ?? only;
    if (target) void pick(target.ref, target.source);
    else if (create && !pickable.length) void pick(create, 'new');
  };

  const close = () => {
    if (!busy) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissOnScrim={!busy}
      width={520}
      title="Switch branch"
      description={
        <>
          In {projectName}, now on <span className="font-mono">{branch}</span>.{' '}
          {dirty > 0
            ? `Your ${dirty === 1 ? 'uncommitted change comes' : `${dirty} uncommitted changes come`} along; if ${dirty === 1 ? 'it clashes' : 'they clash'} with the other branch, nothing changes.`
            : 'Agents in worktrees keep their own branches.'}
        </>
      }
      // By touch a focused field opens the keyboard over the list, which is what most people came for.
      initialFocus={isTouch() ? cancelRef : inputRef}
      footer={
        <Button ref={cancelRef} variant="secondary" size={32} disabled={!!busy} onClick={close}>
          Cancel
        </Button>
      }
    >
      <TextField
        ref={inputRef}
        label="Find or create a branch"
        hideLabel
        placeholder="Find or create a branch…"
        mono
        value={query}
        disabled={!!busy}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onEnter();
          }
        }}
      />
      <div className="flex flex-col gap-3 max-h-[360px] overflow-auto -mx-2 px-2 phone:max-h-none phone:overflow-visible">
        {!list && !loadError && (
          <div className="flex items-center gap-2 text-[12px] text-ink-3">
            <Spinner size={12} label="Loading branches" /> Loading branches…
          </div>
        )}
        {loadError && (
          <p role="alert" className="m-0 text-[12px] text-bad">
            Couldn't list branches: {loadError}
          </p>
        )}
        {create && (
          <BranchButton
            onClick={() => void pick(create, 'new')}
            disabled={!!busy}
            icon="plus"
            label={
              <>
                Create branch <span className="font-mono">{create}</span>
              </>
            }
            meta={busy === create ? 'Switching…' : `from ${branch}`}
          />
        )}
        {list && !groups.length && !create && <p className="m-0 text-[12px] text-ink-3">No branch matches "{query.trim()}".</p>}
        {groups.map((g) => (
          <section key={g.title} aria-label={g.title} className="flex flex-col gap-0.5">
            <h3 className="m-0 mb-1 text-[11px] font-semibold tracking-[0.08em] uppercase text-ink-3">{g.title}</h3>
            <ul className="list-none m-0 p-0 flex flex-col gap-0.5">
              {g.rows.map((r) => (
                <li key={r.ref}>
                  <BranchButton
                    onClick={() => void pick(r.ref, r.source)}
                    disabled={!!busy || !!r.current || !!r.blocked}
                    title={r.blocked}
                    icon={r.current ? 'check' : 'branch'}
                    label={<span className="font-mono">{r.label}</span>}
                    meta={
                      busy === r.ref
                        ? 'Switching…'
                        : r.current
                          ? 'current'
                          : r.blocked
                            ? 'in a worktree'
                            : r.source === 'remote'
                              ? 'check out as local branch'
                              : r.upstream
                    }
                    ariaCurrent={r.current}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {error && (
        <p role="alert" className="m-0 text-[12px] text-bad">
          {error}
        </p>
      )}
    </Dialog>
  );
}

function BranchButton({
  onClick,
  disabled,
  title,
  icon,
  label,
  meta,
  ariaCurrent,
}: {
  onClick: () => void;
  disabled: boolean;
  title?: string;
  icon: 'branch' | 'check' | 'plus';
  label: ReactNode;
  meta?: string;
  ariaCurrent?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-current={ariaCurrent ? 'true' : undefined}
      className={cn(
        'w-full flex items-center gap-2 px-2 py-1.5 rounded-md border-0 bg-transparent text-left text-[12.5px] text-ink cursor-pointer touch:min-h-11 phone:flex-wrap phone:gap-y-0.5',
        'hover:bg-selected focus-visible:bg-selected focus-visible:outline-none',
        'disabled:cursor-default disabled:hover:bg-transparent',
        disabled && !ariaCurrent && 'text-ink-3',
      )}
    >
      <Icon name={icon} size={14} className={ariaCurrent ? 'text-accent' : 'text-ink-3'} />
      <span className="flex-1 min-w-0 truncate phone:basis-[calc(100%-22px)] phone:whitespace-normal phone:wrap-anywhere">{label}</span>
      {meta && <span className="shrink-0 text-[11.5px] text-ink-3 truncate max-w-[45%] phone:max-w-full phone:pl-[22px] phone:whitespace-normal phone:wrap-anywhere">{meta}</span>}
    </button>
  );
}
