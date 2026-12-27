import { countBucket } from '@oide/protocol';
import { capOldest, type EmittedHandler, type ObserverSection } from './state.js';

/** Source control: merge, conflicts, PRs, pull, leftovers, discard and branches. Never paths, branch names or URLs. */

/** The gate's last word and the PR state per agent (memory only), so each PR change is reported once; CI finished once per run. */
const onSummary: EmittedHandler = (ctx, payload) => {
  const summary = payload as { id?: string; pr?: { url: string; state: string; checks?: { state: string } }; verification?: { state: string } };
  if (!summary.id) return;
  ctx.state.gates.set(summary.id, !summary.verification ? 'none' : summary.verification.state === 'verified' ? 'verified' : 'not_verified');
  capOldest(ctx.state.gates, 5000);
  if (!summary.pr) return;
  const { prChecks, prUrls, prState } = ctx.state;
  // CI finished: reported once per run (pending → success/failure), never on first sight.
  const checks = summary.pr.checks?.state;
  const prevChecks = prChecks.get(summary.id);
  if (checks) prChecks.set(summary.id, checks);
  else prChecks.delete(summary.id);
  capOldest(prChecks, 5000);
  if (prevChecks === 'pending' && (checks === 'success' || checks === 'failure')) ctx.emit('pr_checks_finished', { result: checks });
  prUrls.add(summary.pr.url);
  capOldest(prUrls, 1000);
  const prev = prState.get(summary.id);
  prState.set(summary.id, summary.pr.state);
  if (summary.pr.state === 'merged' && prev !== undefined && prev !== 'merged') ctx.emit('pr_merged_detected', {});
};

export const sourceControl: ObserverSection = {
  name: 'source-control',
  commands: {
    'git.mergeLocal': (ctx, { input, output, ms }) => {
      const gate = ctx.state.gates.get((input as { agentId: string }).agentId);
      const o = output as { ok?: boolean; autoStash?: { restored: boolean } };
      ctx.emit('agent_merged', {
        result: o.ok ? 'merged' : 'conflicts',
        local_changes: !o.autoStash ? 'none' : o.autoStash.restored ? 'stashed_restored' : 'stashed_kept',
        ...(ms === undefined ? {} : { duration_ms: Math.min(Math.max(0, Math.round(ms)), 86_400_000) }),
        ...(gate ? { gate } : {}),
      });
    },
    'git.predictMerge': (ctx, { output }) => {
      const o = output as { agentId: string; status: string; files?: string[]; binary?: string[]; submodules?: string[]; target?: { sha: string }; branchSha?: string };
      if (o.status !== 'conflicts') return;
      const key = [o.agentId, o.target?.sha ?? '', o.branchSha ?? ''].join(':');
      const { predicted } = ctx.state;
      if (predicted.has(key)) return;
      predicted.add(key);
      capOldest(predicted, 500);
      ctx.emit('merge_conflict_predicted', {
        files: countBucket(o.files?.length ?? 0),
        binary: (o.binary?.length ?? 0) > 0,
        submodules: (o.submodules?.length ?? 0) > 0,
      });
    },
    'git.askToResolve': (ctx, { input, output }) => {
      const i = input as { agentId: string; source?: 'prediction' | 'merge' };
      const o = output as { files: number; unarchived: boolean; resumed: boolean };
      // Closed by the agent's `review-submitted` (agent events: `merge_conflict_resolved`).
      ctx.state.resolving.set(i.agentId, ctx.now());
      capOldest(ctx.state.resolving, 500);
      ctx.emit('merge_conflict_sent_to_agent', {
        source: i.source ?? 'prediction',
        files: countBucket(o.files),
        agent: o.unarchived ? 'unarchived' : o.resumed ? 'resumed' : 'running',
      });
    },
    'git.openPr': (ctx, { output }) => {
      const o = output as { existing?: boolean; draft?: 'agent' | 'template' | 'plain' | 'given' };
      ctx.emit('pr_opened', { existing: !!o.existing, ...(o.draft ? { draft: o.draft } : {}) });
    },
    'git.leftoverRemove': (ctx, { input, output }) => {
      const i = input as { items: Array<{ confirmSha?: string }>; action?: 'row' | 'merged' | 'orphan-folders' };
      const o = output as { results: Array<{ ok: boolean; removedFolder: boolean; deletedBranch: boolean }> };
      ctx.emit('leftovers_cleaned', {
        action: i.action ?? 'row',
        branches: countBucket(o.results.filter((r) => r.deletedBranch).length),
        folders: countBucket(o.results.filter((r) => r.removedFolder).length),
        failed: countBucket(o.results.filter((r) => !r.ok).length),
        unmerged: i.items.some((x) => !!x.confirmSha),
      });
    },
    'git.discard': (ctx, { input, output }) => {
      const i = input as { files?: string[] };
      const o = output as { reverted: number };
      ctx.emit('changes_reverted', { files: countBucket(o.reverted), all: !i.files });
    },
    'git.switchBranch': (ctx, { input, output }) => {
      const i = input as { source?: 'local' | 'remote' | 'new' };
      const o = output as { dirtyFiles?: string[] };
      ctx.emit('branch_switched', { source: i.source ?? 'local', carried: (o.dirtyFiles?.length ?? 0) > 0 });
    },
    'git.pull': (ctx, { input }) => {
      ctx.emit('project_pulled', { from: (input as { from?: string }).from === 'sidebar' ? 'sidebar' : 'source_control' });
    },
    'git.pullDiverged': (ctx, { input, output }) => {
      const i = input as { strategy: 'rebase' | 'merge'; from?: string };
      const o = output as { conflicts: string[]; pushed: boolean };
      ctx.emit('diverged_pulled', {
        strategy: i.strategy,
        outcome: o.conflicts.length ? 'conflict' : 'ok',
        pushed: !!o.pushed,
        from: i.from === 'sidebar' ? 'sidebar' : 'source_control',
      });
    },
    'git.resolveDiverged': (ctx, { input }) => {
      ctx.emit('diverged_sent_to_agent', { files: countBucket((input as { conflicts?: string[] }).conflicts?.length ?? 0) });
    },
    'git.pushToPr': (ctx, { output }) => {
      const o = output as { pushed: number; committed: boolean };
      ctx.emit('pr_pushed', { commits: countBucket(o.pushed), committed: !!o.committed });
    },
    'shell.openExternal': (ctx, { input }) => {
      // View PR: the URL itself is never sent; it only has to be the PR of an agent main knows.
      const url = (input as { url: string }).url;
      const { prUrls } = ctx.state;
      if (prUrls.has(url)) ctx.emit('pr_view_opened', {});
      else if (url.endsWith('/checks') && prUrls.has(url.slice(0, -'/checks'.length))) ctx.emit('pr_checks_opened', {});
    },
  },
  emitted: { 'agents.summary': onSummary, 'agents.archived': onSummary },
};
