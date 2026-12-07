#!/usr/bin/env node
// Re-runs CI jobs on main that GitHub never gave a runner (.github/workflows/ci-rerun.yml).
//
// Now and then no GitHub-hosted macOS (arm64) runner takes a job: after about 15 minutes GitHub ends it
// "cancelled" (or "abandoned") with no steps and the annotation "The job was not acquired by Runner of
// type hosted even after multiple attempts". That says nothing about the code, but it turns `CI ok` red
// and leaves the commit without a macOS result. `CI ok` dispatches ci-rerun.yml with its run id when it
// fails on main; this script waits for that run to end, then:
//
//   - every failed job is a no-runner job: re-run the failed jobs (they and `CI ok`), like the
//     "Re-run failed jobs" button;
//   - another job failed on its own: re-run only one no-runner job (and `CI ok`, which needs it), so the
//     commit still gets that OS's result and the real failure is neither hidden nor retried;
//   - no no-runner job, a run that is not CI on main, or attempt MAX_ATTEMPTS reached: nothing.
//
// A re-run that ends red again dispatches this again, so a second no-runner job gets its turn; the
// attempt limit ends it. Plain Node and the runner's `gh`, no dependencies.
//
//   node tools/ci-rerun/rerun-no-runner.mjs --run <run id>
//
// See docs/wiki/pages/packaging.md (CI and release workflows).

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const CI_WORKFLOW = '.github/workflows/ci.yml';
export const OK_JOB = 'CI ok';
/** The first attempt and at most two automatic re-runs. */
export const MAX_ATTEMPTS = 3;
export const NOT_ACQUIRED = /not acquired by runner/i;
const PASSED = new Set(['success', 'skipped', 'neutral']);

/** A job that did not pass and never ran a step: maybe no runner took it (its annotations tell). */
export function noStepsFailed(job) {
  return job.status === 'completed' && !PASSED.has(job.conclusion) && (job.steps ?? 0) === 0;
}

/**
 * What to do with a finished run. `run`: the run (path, event, head_branch, status, conclusion, run_attempt);
 * `jobs`: its latest jobs ({ id, name, status, conclusion, steps: count }); `annotations`: messages per job id,
 * for the jobs `noStepsFailed` picked.
 * Returns { action: 'none' | 'failed' | 'job', jobId?, reason }.
 */
export function decide({ run, jobs, annotations, branch = 'main' }) {
  const none = (reason) => ({ action: 'none', reason });
  if (run.path !== CI_WORKFLOW) return none(`not the CI workflow (${run.path})`);
  if (run.head_branch !== branch || run.event === 'pull_request') return none('not a run on main');
  if (run.status !== 'completed') return none('the run has not finished');
  if (run.conclusion !== 'failure') return none(`the run ended ${run.conclusion}`);
  if (run.run_attempt >= MAX_ATTEMPTS) return none(`attempt ${run.run_attempt} of ${MAX_ATTEMPTS}: no more automatic re-runs`);
  const failed = jobs.filter((j) => j.name !== OK_JOB && j.status === 'completed' && !PASSED.has(j.conclusion));
  const noRunner = failed.filter((j) => noStepsFailed(j) && (annotations[j.id] ?? []).some((m) => NOT_ACQUIRED.test(m)));
  if (!noRunner.length) return none('no job went without a runner');
  if (noRunner.length === failed.length) {
    return { action: 'failed', reason: `no runner took ${noRunner.map((j) => j.name).join(', ')}` };
  }
  const real = failed.filter((j) => !noRunner.includes(j));
  return {
    action: 'job',
    jobId: noRunner[0].id,
    reason: `no runner took ${noRunner[0].name}; ${real.map((j) => j.name).join(', ')} failed on its own and is not re-run`,
  };
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function api(path, ...extra) {
  return JSON.parse(gh(['api', ...extra, path]) || 'null');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const i = process.argv.indexOf('--run');
  const runId = i >= 0 ? process.argv[i + 1] : undefined;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!runId || !/^\d{1,20}$/.test(runId) || !repo) {
    console.error('usage: GITHUB_REPOSITORY=owner/repo rerun-no-runner.mjs --run <run id>');
    process.exit(2);
  }
  // `CI ok` dispatches this as its last step, so the run ends a few seconds later.
  let run;
  for (let n = 0; n < 60; n++) {
    run = api(`repos/${repo}/actions/runs/${runId}`);
    if (run.status === 'completed') break;
    await sleep(10_000);
  }
  const jobs = api(`repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`, '--paginate', '--slurp')
    .flatMap((page) => page.jobs)
    .map((j) => ({ id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, steps: j.steps?.length ?? 0 }));
  const annotations = {};
  for (const j of jobs.filter(noStepsFailed)) {
    annotations[j.id] = api(`repos/${repo}/check-runs/${j.id}/annotations`).map((a) => a.message ?? '');
  }
  const d = decide({ run, jobs, annotations });
  console.log(`Run ${runId}, attempt ${run.run_attempt}: ${d.reason}.`);
  if (d.action === 'failed') gh(['api', '--method', 'POST', `repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`]);
  else if (d.action === 'job') gh(['api', '--method', 'POST', `repos/${repo}/actions/jobs/${d.jobId}/rerun`]);
  if (d.action !== 'none') console.log(`::notice::Re-running ${d.action === 'failed' ? 'the failed jobs' : `job ${d.jobId}`} of run ${runId} (no runner took them).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
