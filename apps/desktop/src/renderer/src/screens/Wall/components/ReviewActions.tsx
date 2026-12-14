/**
 * The actions for an agent whose work waits for review: Review diff, Open PR (or View PR) and Push
 * to the PR. Shared by the Wall tile's footer and the suggestions above the Focus composer, so both
 * offer the same buttons under the same conditions.
 */
import { useEffect, useState, type ReactNode, type Ref } from 'react';
import type { AgentSummary } from '@oide/protocol';
import { Button, LinkButton, type ButtonVariant } from '@oide/ui';
import { invokeOr } from '../../../lib/bridge';
import { navigate } from '../../../stores/router';
import { CommitArtifactButton, useKnownRepoState } from '../../../components/ArtifactCommit';
import { PrButton } from '../../../components/PrLink';
import { findWorktree, hasPendingForPr, useGit, useGitData } from '../../SourceControl/gitStore';
import { openPullRequest, pushToPullRequest } from '../actions';
import { shownPr, worksInProjectFolder } from '../logic';

/** "Review diff": the agent's changes in the Review screen (none for a video export session, ADR 0052). */
export function ReviewDiffLink({ agent, ref }: { agent: AgentSummary; ref?: Ref<HTMLAnchorElement> }) {
  if (agent.purpose === 'video-export') return null;
  return (
    <LinkButton
      ref={ref}
      href={`#review/${agent.id}`}
      variant="review"
      onClick={(e) => {
        e.preventDefault();
        navigate('review', { agentId: agent.id });
      }}
    >
      Review diff
    </LinkButton>
  );
}

/**
 * Open PR (no PR yet; not for project-folder work, which has no branch, nor for work the agent pushed to a PR
 * opened before it), View PR (with `showView`), and Push while an open PR lacks the worktree's newest work.
 */
export function PrActions({ agent, showView = true }: { agent: AgentSummary; showView?: boolean }) {
  const pr = shownPr(agent);
  // A video export session (ADR 0052) has no branch, commits or pull request: its work is takes in a folder.
  if (agent.purpose === 'video-export') return null;
  return (
    <>
      {/* Project-folder work is already in the checkout: no branch to open a pull request for (Review offers Commit and Push). */}
      {pr ? showView && <PrButton pr={pr} /> : !worksInProjectFolder(agent) && !agent.pushedTo && <OpenPrButton agent={agent} />}
      {agent.pr && (agent.pr.state === 'open' || agent.pr.state === 'draft') && <PushToPrButton agent={agent} number={agent.pr.number} />}
    </>
  );
}

/**
 * "Open artifact": the artifact itself, in the Artifacts Viewer. A video export tile (VideoTakes) passes the
 * design's title as `children`, a quieter `variant` and an `aria-label`.
 */
export function OpenArtifactLink({ artifactId, children = 'Open artifact', variant = 'review', className, 'aria-label': ariaLabel, title }: { artifactId: string; children?: ReactNode; variant?: ButtonVariant; className?: string; 'aria-label'?: string; title?: string }) {
  return (
    <LinkButton
      href={`#artifacts/${artifactId}`}
      variant={variant}
      className={className}
      aria-label={ariaLabel}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        navigate('artifacts', { artifactId, open: true });
      }}
    >
      {children}
    </LinkButton>
  );
}

/**
 * Commit a repo artifact's uncommitted files (the repo state is kept fresh by whoever shows it). Never for a video
 * export session (ADR 0052): it reads its design and never writes it, so there is nothing of its to commit.
 */
export function CommitArtifactAction({ agent }: { agent: AgentSummary }) {
  const state = useKnownRepoState(agent.purpose === 'video-export' ? undefined : agent.artifactId);
  if (!agent.artifactId || agent.purpose === 'video-export') return null;
  return <CommitArtifactButton artifactId={agent.artifactId} agentId={agent.id} title={agent.title} state={state} />;
}

/** `git.prAvailable` per project, cached for the session (hidden when gh is missing or signed out). */
const prAvailability = new Map<string, Promise<{ available: boolean; reason?: string }>>();
const prAvailabilityKnown = new Map<string, boolean>();
/** What `git.prAvailable` said for the project, once a tile asked (undefined until then): the agent menu hides Open pull request on false. */
export const knownPrAvailable = (projectId: string): boolean | undefined => prAvailabilityKnown.get(projectId);
function usePrAvailable(projectId: string): { available: boolean; reason?: string } {
  const [state, setState] = useState<{ available: boolean; reason?: string }>({ available: true });
  useEffect(() => {
    let cancelled = false;
    let p = prAvailability.get(projectId);
    if (!p) {
      p = invokeOr('git.prAvailable', { projectId }, { available: true }).catch(() => ({ available: true }));
      void p.then((r) => prAvailabilityKnown.set(projectId, r.available));
      prAvailability.set(projectId, p);
    }
    void p.then((r) => !cancelled && setState(r));
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  return state;
}

function OpenPrButton({ agent }: { agent: AgentSummary }) {
  const [busy, setBusy] = useState(false);
  const pr = usePrAvailable(agent.projectId);
  if (!pr.available) return null;
  return (
    <Button
      variant="review-outline"
      loading={busy}
      onClick={async () => {
        // Busy until the browser has the PR page: pushing, `gh pr create` and the hand-off take a while.
        setBusy(true);
        try {
          await openPullRequest(agent.id);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Opening PR…' : 'Open PR'}
    </Button>
  );
}

/**
 * Follow-up work after the PR was opened goes up to that PR (main commits leftover files first).
 * Shown only while the worktree has something the PR lacks: new commits or uncommitted files.
 */
function PushToPrButton({ agent, number }: { agent: AgentSummary; number: number }) {
  const [busy, setBusy] = useState(false);
  useGitData([agent.projectId]);
  const pending = useGit((s) => hasPendingForPr(findWorktree(s.byProject, agent.id)));
  if (!pending && !busy) return null;
  return (
    <Button
      variant="review-outline"
      icon="arrow-up"
      disabled={busy}
      aria-label={`Push new changes to pull request #${number}`}
      title={`Push new changes to pull request #${number}`}
      onClick={async () => {
        setBusy(true);
        await pushToPullRequest(agent.id);
        await useGit.getState().load(agent.projectId);
        setBusy(false);
      }}
    >
      {busy ? 'Pushing…' : 'Push'}
    </Button>
  );
}
