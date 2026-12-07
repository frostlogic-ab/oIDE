import { describe, expect, it } from 'vitest';
import { decide, MAX_ATTEMPTS, noStepsFailed } from '../rerun-no-runner.mjs';

// Recorded from GitHub's API (2026-12-07): run 47854112297 (`gh api .../runs/<id>/jobs?filter=latest`, steps
// counted) and the annotations of its E2E (macos-latest) check run.
const RUN = { path: '.github/workflows/ci.yml', event: 'push', head_branch: 'main', status: 'completed', conclusion: 'failure', run_attempt: 1 };
const JOBS = [
  { conclusion: 'success', id: 146750304560, name: 'Changed files', status: 'completed', steps: 3 },
  { conclusion: 'success', id: 146750366348, name: 'Typecheck, lint, wiki, licences', status: 'completed', steps: 14 },
  { conclusion: 'success', id: 146750366547, name: 'Unit tests (macos-latest)', status: 'completed', steps: 10 },
  { conclusion: 'success', id: 146750366617, name: 'Unit tests (ubuntu-latest)', status: 'completed', steps: 10 },
  { conclusion: 'cancelled', id: 146750366645, name: 'E2E (macos-latest)', status: 'completed', steps: 0 },
  { conclusion: 'success', id: 146750366650, name: 'E2E (ubuntu-latest)', status: 'completed', steps: 13 },
  { conclusion: 'success', id: 146750366741, name: 'Unit tests (windows-latest)', status: 'completed', steps: 10 },
  { conclusion: 'failure', id: 146750366903, name: 'E2E (windows-latest)', status: 'completed', steps: 13 },
  { conclusion: 'failure', id: 146763646371, name: 'CI ok', status: 'completed', steps: 3 },
];
const NO_RUNNER = {
  146750366645: [
    'The job was not acquired by Runner of type hosted even after multiple attempts',
    'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.',
  ],
};
const windowsPasses = JOBS.map((j) => (j.name === 'E2E (windows-latest)' ? { ...j, conclusion: 'success' } : j));

describe('ci-rerun: jobs no runner picked up', () => {
  it('re-runs the failed jobs when only no-runner jobs failed', () => {
    const d = decide({ run: RUN, jobs: windowsPasses, annotations: NO_RUNNER });
    expect(d).toMatchObject({ action: 'failed' });
    expect(d.reason).toContain('E2E (macos-latest)');
  });

  it('re-runs only the no-runner job when another job failed on its own (run 47854112297)', () => {
    const d = decide({ run: RUN, jobs: JOBS, annotations: NO_RUNNER });
    expect(d).toMatchObject({ action: 'job', jobId: 146750366645 });
    expect(d.reason).toContain('E2E (windows-latest) failed on its own');
  });

  it('asks only about jobs that failed without a step', () => {
    expect(JOBS.filter(noStepsFailed).map((j) => j.id)).toEqual([146750366645]);
  });

  it('leaves a job cancelled for another reason alone (no "not acquired" annotation)', () => {
    expect(decide({ run: RUN, jobs: windowsPasses, annotations: {} }).action).toBe('none');
    expect(decide({ run: RUN, jobs: windowsPasses, annotations: { 146750366645: ['The operation was canceled.'] } }).action).toBe('none');
  });

  it('leaves a run with only real failures alone', () => {
    const real = JOBS.map((j) => (j.name === 'E2E (macos-latest)' ? { ...j, conclusion: 'failure', steps: 13 } : j));
    expect(decide({ run: RUN, jobs: real, annotations: NO_RUNNER }).action).toBe('none');
  });

  it(`stops at attempt ${MAX_ATTEMPTS}`, () => {
    expect(decide({ run: { ...RUN, run_attempt: MAX_ATTEMPTS - 1 }, jobs: windowsPasses, annotations: NO_RUNNER }).action).toBe('failed');
    expect(decide({ run: { ...RUN, run_attempt: MAX_ATTEMPTS }, jobs: windowsPasses, annotations: NO_RUNNER }).action).toBe('none');
  });

  it('only touches finished, failed CI runs on main', () => {
    const args = { jobs: windowsPasses, annotations: NO_RUNNER };
    expect(decide({ ...args, run: { ...RUN, path: '.github/workflows/codeql.yml' } }).action).toBe('none');
    expect(decide({ ...args, run: { ...RUN, head_branch: 'feature' } }).action).toBe('none');
    expect(decide({ ...args, run: { ...RUN, event: 'pull_request' } }).action).toBe('none');
    expect(decide({ ...args, run: { ...RUN, status: 'in_progress' } }).action).toBe('none');
    expect(decide({ ...args, run: { ...RUN, conclusion: 'success' } }).action).toBe('none');
    expect(decide({ ...args, run: { ...RUN, event: 'workflow_dispatch' } }).action).toBe('failed');
  });
});
