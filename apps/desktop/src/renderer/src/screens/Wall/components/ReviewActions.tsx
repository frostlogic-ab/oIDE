/**
 * The actions for an agent whose work waits for review: Review diff, Open PR (or View PR) and Push
 * to the PR. Shared by the Wall tile's footer and the suggestions above the Focus composer, so both
 * offer the same buttons under the same conditions.
 */
import { useEffect, useState, type Ref } from 'react';
import type { AgentSummary } from '@oide/protocol';
import { Button, LinkButton } from '@oide/ui';
import { invokeOr } from '../../../lib/bridge';
import { navigate } from '../../../stores/router';
import { CommitArtifactButton, useKnownRepoState } from '../../../components/ArtifactCommit';
import { PrButton } from '../../../components/PrLink';
import { findWorktree, hasPendingForPr, useGit, useGitData } from '../../SourceControl/gitStore';
import { openPullRequest, pushToPullRequest } from '../actions';
import { shownPr, worksInProjectFolder } from '../logic';

/** "Review diff": the agent's changes in the Review screen. */
export function ReviewDiffLink({ agent, ref }: { agent: AgentSummary; ref?: Ref<HTMLAnchorElement> }) {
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
  return (
    <>
      {/* Project-folder work is already in the checkout: no branch to open a pull request for (Review offers Commit and Push). */}
      {pr ? showView && <PrButton pr={pr} /> : !worksInProjectFolder(agent) && !agent.pushedTo && <OpenPrButton agent={agent} />}
      {agent.pr && (agent.pr.state === 'open' || agent.pr.state === 'draft') && <PushToPrButton agent={agent} number={agent.pr.number} />}
    </>
  );
}

/** "Open artifact": the artifact itself, in the Artifacts Viewer. */
export function OpenArtifactLink({ artifactId }: { artifactId: string }) {
  return (
    <LinkButton
      href={`#artifacts/${artifactId}`}
      variant="review"
      onClick={(e) => {
        e.preventDefault();
        navigate('artifacts', { artifactId, open: true });
      }}
    >
      Open artifact
    </LinkButton>
  );
}

/** Commit a repo artifact's uncommitted files (the repo state is kept fresh by whoever shows it). */
export function CommitArtifactAction({ agent }: { agent: AgentSummary }) {
  const state = useKnownRepoState(agent.artifactId);
  if (!agent.artifactId) return null;
  return <CommitArtifactButton artifactId={agent.artifactId} agentId={agent.id} title={agent.title} state={state} />;
}

/** `git.prAvailable` per project, cached for the session (hidden when gh is missing or signed out). */
const prAvailability = new Map<string, Promise<{ available: boolean; reason?: string }>>();
function usePrAvailable(projectId: string): { available: boolean; reason?: string } {
  const [state, setState] = useState<{ available: boolean; reason?: string }>({ available: true });
  useEffect(() => {
    let cancelled = false;
    let p = prAvailability.get(projectId);
    if (!p) {
      p = invokeOr('git.prAvailable', { projectId }, { available: true }).catch(() => ({ available: true }));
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
