import { useEffect, useId, useState } from 'react';
import { create } from 'zustand';
import { Button, Checkbox, Dialog } from '@oide/ui';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useProjects } from '../../stores/projects';
import { toast } from '../../stores/ui';
import { useGit } from './gitStore';
import { divergedCopy, type DivergedStrategy } from './model';

type From = 'sidebar' | 'source-control';

interface DivergedState {
  projectId?: string;
  from: From;
  show(projectId: string, from: From): void;
  hide(): void;
}

/** One dialog for the whole app (mounted in App.tsx); Pull on a diverged branch opens it. */
export const useDiverged = create<DivergedState>()((set) => ({
  from: 'source-control',
  show: (projectId, from) => set({ projectId, from }),
  hide: () => set({ projectId: undefined }),
}));

export function openDiverged(projectId: string, from: From = 'source-control'): void {
  useDiverged.getState().show(projectId, from);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The way out of "Not possible to fast-forward": the main checkout has commits its upstream lacks and
 * the upstream has commits it lacks. Rebase (recommended) or merge, optionally push afterwards. A
 * conflict changes nothing (main aborts) and offers to hand the conflicting files to an agent.
 */
export function DivergedDialog() {
  const projectId = useDiverged((s) => s.projectId);
  const from = useDiverged((s) => s.from);
  const project = useProjects((s) => s.list.find((p) => p.id === projectId));
  const sync = useGit((s) => (projectId ? s.byProject[projectId]?.sync : undefined));
  const [strategy, setStrategy] = useState<DivergedStrategy>('rebase');
  const [push, setPush] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [conflicts, setConflicts] = useState<string[]>();
  const name = useId();

  useEffect(() => {
    if (!projectId) return;
    setStrategy('rebase');
    setPush(true);
    setError(undefined);
    setConflicts(undefined);
  }, [projectId]);

  const open = !!projectId;
  const close = () => {
    if (!busy) useDiverged.getState().hide();
  };
  if (!open || !projectId) return <Dialog open={false} onClose={close} title="" />;

  const branch = sync?.branch ?? 'main';
  const upstream = sync?.upstream ?? 'origin';
  const ahead = sync?.ahead ?? 0;
  const behind = sync?.behind ?? 0;
  const dirty = sync?.dirtyFiles.length ?? 0;
  const copy = divergedCopy(strategy, push);

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await oide.invoke('git.pullDiverged', { projectId, strategy, push, from });
      useGit.getState().patch(projectId, { sync: r.sync });
      if (r.conflicts.length) {
        setConflicts(r.conflicts);
        return;
      }
      const did = strategy === 'rebase' ? `Rebased ${branch} on ${upstream}` : `Merged ${upstream} into ${branch}`;
      if (r.pushError) toast(`${did}, but the push failed: ${r.pushError}`, 'warning');
      else toast(r.pushed ? `${did} and pushed` : did, 'success');
      useDiverged.getState().hide();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
      void useGit.getState().load(projectId);
    }
  };

  const askAgent = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const spawned = await oide.invoke('git.resolveDiverged', { projectId, conflicts: conflicts ?? [] });
      for (const a of spawned) useAgents.getState().applySummary(a);
      toast(`Started "${spawned[0]?.title ?? 'an agent'}". Merge its branch into ${branch} when it's done, then push.`, 'success');
      useDiverged.getState().hide();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (conflicts) {
    const verb = strategy === 'rebase' ? 'Rebasing' : 'Merging';
    return (
      <Dialog
        open
        onClose={close}
        dismissOnScrim={!busy}
        width={520}
        title={`${verb} conflicts in ${plural(conflicts.length, 'file')}`}
        description={`In ${project?.name ?? 'this project'}. Nothing was changed: ${branch} is exactly as it was. An agent can combine the two sides on its own worktree; you then review and merge its branch into ${branch}.`}
        footer={
          <>
            <Button variant="secondary" size={32} disabled={busy} onClick={close}>
              Close
            </Button>
            {strategy === 'rebase' && (
              <Button variant="secondary" size={32} disabled={busy} onClick={() => {
                  setConflicts(undefined);
                  setStrategy('merge');
                }}
              >
                Try merge instead
              </Button>
            )}
            <Button variant="primary" size={32} disabled={busy} onClick={() => void askAgent()}>
              {busy ? 'Starting…' : 'Ask an agent to resolve'}
            </Button>
          </>
        }
      >
        <ul aria-label="Conflicting files" className="m-0 p-0 list-none flex flex-col gap-1 max-h-[220px] overflow-auto phone:max-h-none phone:overflow-visible">
          {conflicts.map((f) => (
            <li key={f} className="font-mono text-[12px] text-ink-2 break-all">
              {f}
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="mt-3 mb-0 text-[12px] text-bad">
            {error}
          </p>
        )}
      </Dialog>
    );
  }

  const options: Array<{ v: DivergedStrategy; label: string; desc: string }> = [
    {
      v: 'rebase',
      label: 'Rebase my commits on top (recommended)',
      desc: `Replays your ${plural(ahead, 'local commit')} after the ${plural(behind, 'new one')} from ${upstream}. History stays a straight line.`,
    },
    { v: 'merge', label: 'Merge', desc: `Keeps both histories as they are and adds a merge commit on ${branch}.` },
  ];

  return (
    <Dialog
      open
      onClose={close}
      dismissOnScrim={!busy}
      width={520}
      title={`${branch} and ${upstream} have diverged`}
      description={`In ${project?.name ?? 'this project'}. ${branch} has ${plural(ahead, 'commit')} that ${ahead === 1 ? "isn't" : "aren't"} on ${upstream}, and ${upstream} has ${plural(behind, 'commit')} that ${branch} doesn't. A fast-forward pull can't combine them.`}
      footer={
        <>
          <Button variant="secondary" size={32} disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" size={32} disabled={busy} onClick={() => void run()}>
            {busy ? copy.busy : copy.action}
          </Button>
        </>
      }
    >
      <fieldset className="m-0 p-0 border-0 flex flex-col gap-2.5">
        <legend className="text-[12px] font-semibold text-ink-2 mb-2 p-0">How to combine them</legend>
        {options.map((o) => (
          <label key={o.v} className="flex items-start gap-2 text-[13px] cursor-pointer touch:min-h-11 phone:wrap-anywhere">
            <input
              type="radio"
              name={name}
              value={o.v}
              checked={strategy === o.v}
              disabled={busy}
              onChange={() => setStrategy(o.v)}
              className="accent-accent mt-[3px]"
            />
            <span className="flex flex-col gap-0.5">
              <span>{o.label}</span>
              <span className="text-[12px] text-ink-3">{o.desc}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="mt-3.5">
        <Checkbox checked={push} disabled={busy} onChange={setPush} label={<span className="phone:wrap-anywhere">Push to {upstream} when done</span>} />
      </div>
      {dirty > 0 && (
        <p className="mt-3 mb-0 text-[12px] text-ink-3">
          Your {plural(dirty, 'uncommitted file')} {dirty === 1 ? 'is' : 'are'} set aside while this runs and put back after.
        </p>
      )}
      <p className="mt-3 mb-0 text-[12px] text-ink-3">If the two sides conflict, nothing is changed and you can hand the conflicts to an agent.</p>
      {error && (
        <p role="alert" className="mt-3 mb-0 text-[12px] text-bad">
          {error}
        </p>
      )}
    </Dialog>
  );
}
