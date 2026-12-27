import { BOARD_LIMITS, DEFAULT_ACCOUNT, designMismatch, spawnDefaultAccount, unmetCriteria, type AccountsSettings, type ModelStrategy } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import type { Services } from '../services/index.js';
import { sendReviewFeedback } from '../services/review-feedback.js';
import { LeftoverError } from '../services/leftovers.js';
import { DesignCompareError } from '../services/design-compare.js';

const OK = { ok: true as const };

/**
 * The account an agent main starts for the user (Combine diverged, Reconcile) runs on: the default for new
 * agents (Settings › Claude Code › Accounts) when it is an extra account that still exists, else none (the
 * CLI's own config). None when the lead is a custom model (`custom:<id>`, "Your models"): no Claude plan, as in Spawn.
 */
function newAgentAccount(accounts: AccountsSettings, strategy: ModelStrategy): string | undefined {
  if (strategy.lead.model.startsWith('custom:')) return undefined;
  const key = spawnDefaultAccount(accounts);
  return key === DEFAULT_ACCOUNT ? undefined : key;
}

/** git.* */
export function registerGitHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  const g = s.git;
  router.register('git.sync', ({ projectId }) => g.sync(projectId));
  router.register('git.fetch', ({ projectId }) => g.fetch(projectId));
  router.register('git.pull', ({ projectId }) => g.pull(projectId));
  router.register('git.push', ({ projectId }) => g.push(projectId));
  router.register('git.pullDiverged', ({ projectId, strategy, push }) => g.pullDiverged(projectId, strategy, push));
  router.register('git.commit', ({ projectId, message, files }) => g.commit(projectId, message, files));
  router.register('git.discard', ({ projectId, files }) => g.discard(projectId, files));
  router.register('git.branches', ({ projectId }) => g.branches(projectId));
  router.register('git.switchBranch', ({ projectId, branch, source }) => g.switchBranch(projectId, branch, source));
  router.register('git.log', ({ projectId, ref, limit }) => g.log(projectId, ref, limit));
  router.register('git.worktrees', ({ projectId }) => g.worktrees(projectId));
  router.register('git.overlaps', ({ projectId }) => g.overlaps(projectId));
  router.register('git.diff', ({ agentId }) => g.diff(agentId));
  router.register('git.mergeLocal', ({ agentId, unread }) => g.mergeLocal(agentId, unread ? { unread } : {}));
  router.register('git.predictMerge', ({ agentId, refresh, withMainStatus }) => g.predictMerge(agentId, { refresh, withMainStatus }));
  router.register('git.askToResolve', ({ agentId, source }) => {
    // The user hands the agent its merge conflicts: the verification gate steps aside (ADR 0036).
    s.verification.noteUserAction(agentId);
    // The person's click: it may continue an agent over its budget per card (one more budget).
    return g.askToResolve(agentId, source, { byPerson: true });
  });
  router.register('git.openPr', ({ agentId, title, body }) => g.openPr(agentId, title, body));
  router.register('git.pushToPr', ({ agentId }) => g.pushToPr(agentId));
  router.register('git.prAvailable', ({ projectId }) => {
    if (projectId === undefined) return g.prAvailable();
    s.projects.require(projectId);
    return g.prAvailable(projectId);
  });
  // Main stays green (autopilot.md): main's CI as last seen, or why it is not watched (Readiness).
  router.register('git.mainCi', ({ projectId }) => {
    s.projects.require(projectId);
    return s.mainCi.status(projectId);
  });
  router.register('git.pruneOrphans', ({ projectId }) => g.pruneOrphans(projectId));
  // Settings › Projects › Agent branches and worktrees: read-only list; deletes only what a person picked.
  // Warm worktrees: Settings › Projects and Autopilot readiness say how many are ready.
  router.register('git.readyWorktrees', ({ projectId }) => {
    s.projects.require(projectId);
    return s.pool.status(projectId);
  });
  router.register('git.leftovers', ({ projectId }) => g.leftovers.list(projectId));
  router.register('git.leftoverSize', async ({ projectId, path }) => {
    try {
      return await g.leftovers.size(projectId, path);
    } catch (err) {
      if (err instanceof LeftoverError) throw new IpcError(err.message, 'invalid_input');
      throw err;
    }
  });
  router.register('git.leftoverRemove', async ({ projectId, items }) => ({ results: await g.leftovers.remove(projectId, items) }));
  // Auto-merge through the forge (ADR 0038): what oIDE found about the base branch rules, and Review's Turn off.
  router.register('git.autoMergeGuard', ({ projectId, refresh }) => g.autoMergeGuard(projectId, refresh === true));
  router.register('git.autoMergeOff', async ({ agentId }) => {
    s.agents.require(agentId);
    await g.autoMergeOff(agentId);
    return OK;
  });

  // Diverged main checkout whose rebase/merge conflicted: an agent combines the two sides on a worktree.
  router.register('git.resolveDiverged', async ({ projectId, conflicts }) => {
    const p = s.projects.require(projectId);
    const sync = await g.sync(projectId);
    if (!sync.branch || !sync.upstream) throw new IpcError(`${p.name} has no upstream branch to combine with.`, 'conflict');
    if (!(sync.ahead > 0 && sync.behind > 0)) throw new IpcError(`${sync.branch} and ${sync.upstream} have not diverged any more. Pull or push instead.`, 'conflict');
    const files = conflicts.length ? conflicts.map((f) => `- ${f}`).join('\n') : '- (git will tell you when you merge)';
    const settings = s.store.settings.get();
    const strategy = s.store.settings.strategyFor();
    const accountId = newAgentAccount(settings.accounts, strategy);
    const goal = [
      `The user's ${sync.branch} and ${sync.upstream} have diverged: ${sync.ahead} local ${sync.ahead === 1 ? 'commit is' : 'commits are'} not on ${sync.upstream}, and ${sync.upstream} has ${sync.behind} ${sync.behind === 1 ? 'commit' : 'commits'} that ${sync.branch} lacks. Combining them in the main checkout conflicts.`,
      `Your worktree starts from the local ${sync.branch}. Run \`git fetch\`, then \`git merge ${sync.upstream}\`, and resolve each conflict keeping the intent of both sides.`,
      `Files that conflicted:\n${files}`,
      `Run the project checks, commit the merge, and call submit_for_review when done. Do not push. Once the user merges your branch into ${sync.branch}, it holds both sides and is ready to push.`,
    ].join('\n\n');
    return s.agents.spawn({
      projectId,
      title: `Combine ${sync.branch} with ${sync.upstream}`.slice(0, 200),
      goal,
      workIn: 'worktree-from-main',
      baseRef: sync.branch,
      mode: settings.claude.defaultMode === 'bypassPermissions' && !settings.claude.allowBypass ? 'auto' : settings.claude.defaultMode,
      strategy,
      // The default for new agents (Settings › Claude Code › Accounts), as Spawn preselects it.
      ...(accountId ? { accountId } : {}),
    });
  });

  // "Ask an agent to reconcile": a new worktree from the first branch, both branches and the overlap in the goal.
  router.register('git.reconcile', async ({ projectId, agentIds }) => {
    s.projects.require(projectId);
    const [a, b] = agentIds.map((id) => s.agents.require(id));
    // Both branches must live in this project's repository (another project's branch does not exist
    // here), and reconciling a branch with itself has nothing to combine.
    if (a!.projectId !== projectId || b!.projectId !== projectId) throw new IpcError('Both agents must belong to this project to reconcile their work.', 'invalid_input');
    if (a!.id === b!.id) throw new IpcError('Pick two different agents to reconcile.', 'invalid_input');
    if (!a!.branch || !b!.branch) throw new IpcError('Both agents need their own branch to reconcile.', 'conflict');
    if (a!.branch === b!.branch) throw new IpcError('Both agents work on the same branch; there is nothing to reconcile.', 'conflict');
    const overlap = (await g.overlaps(projectId)).find((o) => o.agentIds.includes(a!.id) && o.agentIds.includes(b!.id));
    const files = overlap?.files.length ? overlap.files.map((f) => `- ${f}`).join('\n') : '- (no overlapping files detected right now)';
    const settings = s.store.settings.get();
    const strategy = s.store.settings.strategyFor();
    const accountId = newAgentAccount(settings.accounts, strategy);
    const goal = [
      `Two agents changed the same files in parallel. Reconcile their work into one branch.`,
      `Branch 1: ${a!.branch} ("${a!.title}"). Your worktree starts from this branch.`,
      `Branch 2: ${b!.branch} ("${b!.title}"). Merge it in with \`git merge ${b!.branch}\`.`,
      `Overlapping files:\n${files}`,
      overlap?.conflicts ? 'git merge-tree predicts real conflicts: resolve each one, keeping the intent of both changes.' : 'Check that both changes still work together.',
      'Run the project checks, commit, and call submit_for_review when done.',
    ].join('\n\n');
    return s.agents.spawn({
      projectId,
      title: `Reconcile ${a!.title} + ${b!.title}`.slice(0, 200),
      goal,
      workIn: 'worktree-from-main',
      baseRef: a!.branch,
      mode: settings.claude.defaultMode === 'bypassPermissions' && !settings.claude.allowBypass ? 'auto' : settings.claude.defaultMode,
      strategy,
      // The default for new agents (Settings › Claude Code › Accounts), as Spawn preselects it.
      ...(accountId ? { accountId } : {}),
    });
  });
}

/** review.* (comments in the store; Send feedback = one review-feedback message with file:line refs) */
export function registerReviewHandlers(router: IpcRouter, s: Services, _ctx: MainContext): void {
  const r = s.store.review;
  router.register('review.comments', ({ agentId }) => r.comments(agentId));
  router.register('review.addComment', ({ agentId, path, line, side, body }) => {
    s.agents.require(agentId);
    return r.addComment({ agentId, path, ...(line !== undefined ? { line, side } : {}), body });
  });
  router.register('review.updateComment', ({ commentId, body }) => {
    const c = r.updateComment(commentId, body);
    if (!c) throw new IpcError('This comment was already sent or deleted.', 'not_found');
    return c;
  });
  router.register('review.deleteComment', ({ commentId }) => {
    if (!r.deleteComment(commentId)) throw new IpcError(`Unknown comment ${commentId}`, 'not_found');
    return OK;
  });
  router.register('review.sendFeedback', ({ agentId, note }) => {
    const agent = s.agents.require(agentId);
    const unmet = agent.reviewVerdict && !agent.reviewVerdict.criteriaSent ? unmetCriteria(agent.reviewVerdict) : [];
    const design = agent.reviewVerdict && !agent.reviewVerdict.designSent ? designMismatch(agent.reviewVerdict) : [];
    if (!r.comments(agentId).some((c) => !c.sent) && !note?.trim() && !unmet.length && !design.length) throw new IpcError('No unsent comments and no note to send.', 'invalid_input');
    // The user takes over from the verification gate (ADR 0036): its running step stops, its state clears.
    s.verification.noteUserAction(agentId);
    // The same code as the gate's send-back: deliver first, then mark sent (unmet criteria and a design mismatch go once, first).
    sendReviewFeedback(
      { send: (id, m) => s.agents.send(id, m, { byPerson: true }), review: r, verdict: (id) => s.agents.supervisor.get(id)?.reviewVerdict, setVerdict: (id, v) => s.agents.supervisor.setReviewVerdict(id, v) },
      agentId,
      note,
    );
    // Flow (Usage › Flow): the person answered the work; the time it waited ends here.
    s.agents.noteFlow(agentId, 'feedback_sent');
    return OK;
  });
  router.register('review.setViewed', ({ agentId, path, viewed }) => {
    r.setViewed(agentId, path, viewed);
    return OK;
  });
  router.register('review.viewed', ({ agentId }) => r.viewed(agentId));
  // A screenshot of the agent's review (ADR 0041): only an id on that agent's own review, read from
  // its own evidence folder and checked as a PNG.
  router.register('review.evidence', async ({ agentId, id }) => {
    const agent = s.agents.require(agentId);
    if (!agent.review?.evidence?.some((e) => e.id === id)) throw new IpcError('This screenshot is not on the review of this agent.', 'not_found');
    const shot = await s.capture.read(agentId, id);
    if (!shot) throw new IpcError('This screenshot is no longer available.', 'not_found');
    return { mediaType: 'image/png' as const, dataBase64: shot.png.toString('base64'), width: shot.width, height: shot.height, ...(shot.pageWidth ? { pageWidth: shot.pageWidth } : {}) };
  });
  // Review › The card: the title and acceptance criteria of the card this agent works on.
  router.register('review.card', async ({ agentId }) => (await s.cardChanges.cardFor(agentId, s.agents.require(agentId).autopilot)) ?? null);
  // Review › Compare with design (ADR 0041 amendment): the designs linked on the agent's card, and one
  // of them rendered at a screenshot's width. Only a design linked on that agent's own card.
  router.register('review.designs', async ({ agentId }) => {
    s.agents.require(agentId);
    return (await s.designCompare.designs(agentId)).slice(0, BOARD_LIMITS.designs);
  });
  router.register('review.designShot', async ({ agentId, artifactId, width, page }) => {
    s.agents.require(agentId);
    try {
      return await s.designCompare.shot(agentId, artifactId, width, page);
    } catch (err) {
      if (err instanceof DesignCompareError) throw new IpcError(err.message, err.code);
      throw err;
    }
  });
  // Request a review (ADR 0034): a read-only reviewer agent on the agent's branch.
  router.register('review.requestReview', async ({ agentId }) => {
    s.agents.require(agentId);
    return s.reviewer.start(agentId, 'manual');
  });
  router.register('review.reviewerState', ({ agentId }) => s.reviewer.state(agentId));
  // The verification gate (ADR 0036): "Changed since verified".
  router.register('verification.changed', async ({ agentId }) => {
    s.agents.require(agentId);
    return { changed: await s.verification.changed(agentId) };
  });
}
