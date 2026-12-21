import { useState } from 'react';
import { WORKTREE_POOL_MAX, readyWorktreesText, worktreePoolOf, type Project, type Settings } from '@oide/protocol';
import { cn } from '@oide/ui';
import { useReadyWorktrees } from '../../lib/readyWorktrees';
import { Row, inp, savePatch } from './ui';

/** When a merged agent's worktree becomes ready, under Settings › Agents › Clean up worktrees. */
const WHEN: Record<Settings['agents']['cleanup'], string> = {
  'right-away': '',
  'after-7-days': ' With Settings › Agents › Clean up worktrees on After 7 days, a merged agent’s worktree is ready only when oIDE starts 7 days or more after the merge. Choose Right away there to reuse it at once.',
  never: ' Settings › Agents › Clean up worktrees is Never, so the worktrees of merged agents are not reused.',
};

/**
 * Settings › Projects › Keep up to N ready worktrees (git-worktrees.md › Warm worktrees). Per project, on this
 * computer, 2 by default, 0 turns it off; trusted projects only (the panel shows it only there).
 */
export function ProjectReadyWorktrees({ project, settings, onSaved }: { project: Project; settings: Settings; /** A change was saved (the Autopilot screen counts it). */ onSaved?: () => void }) {
  const size = worktreePoolOf(settings, project.id);
  const now = readyWorktreesText(useReadyWorktrees(project.id));
  const [busy, setBusy] = useState(false);
  const save = async (n: number) => {
    setBusy(true);
    const saved = await savePatch({ agents: { worktrees: { pool: { [project.id]: n } } } });
    setBusy(false);
    if (saved) onSaved?.();
  };
  return (
    <Row
      setting={`agents.worktrees.pool.${project.id}`}
      title="Keep up to N ready worktrees"
      desc={
        <>
          {`When an agent is finished, oIDE keeps its worktree, emptied but with its installed dependencies, for the next agent of this project. 0 turns it off.${size > 0 ? WHEN[settings.agents.cleanup] : ''}`}
          <span role="status" className="block text-ink-2">
            {now}
          </span>
        </>
      }
      info="Where oIDE would delete a merged agent's worktree, or one you discard with nothing uncommitted in it, it puts the folder back on the default branch and deletes every changed and untracked file instead. Files git ignores, such as node_modules or .venv, stay, so the next agent's setup only updates them. The setup always runs. While Autopilot has cards to start and the computer is quiet, oIDE also prepares new ones in the background, and it updates the ready ones when the dependencies on the default branch change. Each ready worktree takes disk space; lowering the number deletes the extra ones. On this computer only."
    >
      {({ titleId, descId }) => (
        <select aria-labelledby={titleId} aria-describedby={descId} className={cn(inp, 'w-[74px]')} disabled={busy} value={size} onChange={(e) => void save(Number(e.target.value))}>
          {Array.from({ length: WORKTREE_POOL_MAX + 1 }, (_, n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}
