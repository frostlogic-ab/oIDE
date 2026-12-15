/**
 * The verification gate (ADR 0036, wiki verification.md): words for `AgentSummary.verification`,
 * shared by the Wall tile (badge, steps line) and Review › Verification. Pure: no React, no stores.
 */
import { gateBatchStepText, type AgentSummary, type AgentVerification, type ChecksRun } from '@oide/protocol';
import type { BadgeTone } from '@oide/ui';

/** "Round 2 of 3" (send-backs so far, of the bound); "First pass" before anything was sent back. */
export function roundText(v: Pick<AgentVerification, 'round' | 'maxRounds'>): string {
  return v.round === 0 ? 'First pass' : `Round ${v.round} of ${v.maxRounds}`;
}

export interface VerificationBadge {
  label: string;
  tone: BadgeTone;
}

/**
 * The Wall badge: Checking, In review, Fixing checks / Fixing review findings, Verified, Gate failed,
 * Checks did not run.
 * Its tooltip (round, reason, what the state means) is `gateTip` in lib/badgeTips.ts.
 */
export function verificationBadge(v: AgentVerification): VerificationBadge {
  switch (v.state) {
    case 'checking':
      return { label: v.retry ? 'Checks retry later' : 'Checking', tone: 'review' };
    case 'reviewing':
      return { label: 'In review', tone: 'review' };
    case 'fixing':
      return { label: v.fixing === 'review' ? 'Fixing review findings' : v.fixing === 'conflicts' ? 'Resolving conflicts with main' : 'Fixing checks', tone: 'warn' };
    case 'verified':
      return { label: 'Verified', tone: 'ok' };
    case 'failed':
      return { label: v.line ? 'Line problem' : 'Gate failed', tone: 'warn' };
    case 'needs-person':
      return { label: 'Checked, needs a person', tone: 'warn' };
    case 'base-failing':
      return { label: mainFailsLabel(v), tone: 'neutral' };
    case 'checks-missing':
      return { label: checksMissingLabel(v.missing), tone: 'warn' };
  }
}

/** "Main fails this check too" (one check), "Main fails these checks too" (more). */
export function mainFailsLabel(v: Pick<AgentVerification, 'base'>): string {
  return (v.base?.failing.length ?? 1) > 1 ? 'Main fails these checks too' : 'Main fails this check too';
}

/** "Checks did not run: merge main" (or what else gets them to run): never Verified (ADR 0036). */
export function checksMissingLabel(missing: AgentVerification['missing']): string {
  if (missing === 'not-accepted') return 'Checks list changed: accept it';
  if (missing === 'unreadable') return 'Checks file unreadable';
  return `Checks did not run: ${missing === 'off' ? 'turned off' : 'merge main'}`;
}

/** The gate is still at work (checking, reviewing, or waiting on the agent's fix): a user message stops it. */
export function isGateRunning(v: Pick<AgentVerification, 'state'> | undefined): boolean {
  return v?.state === 'checking' || v?.state === 'reviewing' || v?.state === 'fixing';
}

export type StepTone = 'ok' | 'bad' | 'warn' | 'running' | 'muted';

const CHECKS_STEP: Record<AgentVerification['checks'], { text: string; tone: StepTone }> = {
  pending: { text: 'waiting', tone: 'muted' },
  running: { text: 'running', tone: 'running' },
  passed: { text: 'passed', tone: 'ok' },
  failed: { text: 'failed', tone: 'bad' },
  skipped: { text: 'skipped', tone: 'muted' },
  'base-failing': { text: 'fail on main too', tone: 'muted' },
};

const REVIEWER_STEP: Record<AgentVerification['reviewer'], { text: string; tone: StepTone }> = {
  off: { text: 'off', tone: 'muted' },
  pending: { text: 'waiting', tone: 'muted' },
  running: { text: 'running', tone: 'running' },
  pass: { text: 'pass', tone: 'ok' },
  fail: { text: 'fail', tone: 'bad' },
  no_verdict: { text: 'no verdict', tone: 'bad' },
  skipped: { text: 'skipped', tone: 'muted' },
};

/** "in 2 min", "in 30 s", "soon": when a retry of the checks is due. */
export function retryIn(at: number, now: number): string {
  const ms = at - now;
  if (ms <= 0) return 'soon';
  if (ms < 60_000) return `in ${Math.max(1, Math.round(ms / 1000))} s`;
  return `in ${Math.round(ms / 60_000)} min`;
}

/**
 * The two steps of a pass with their outcome: Checks (passed…) and Review (pass, off…). With the agent's
 * check run: "changed, accept them" while the project's changed list waits for a person, "waiting for the machine" while the run waits for room, "retry when the machine is quiet, within 2 min" after a failure
 * that looked like the machine (wiki verification.md › Overloaded machine). In a gate batch (ADR 0050): "together with
 * 3 others", "waiting up to 2 min for more submissions", "finding which change failed".
 */
export function verificationSteps(
  v: Pick<AgentVerification, 'checks' | 'reviewer' | 'retry'>,
  run?: Pick<ChecksRun, 'state' | 'waiting' | 'waitingUntil' | 'together' | 'failedBatch'>,
  now = Date.now(),
): Array<{ name: 'Checks' | 'Review'; text: string; tone: StepTone }> {
  const batch = v.checks === 'running' ? gateBatchStepText(run, now) : undefined;
  const checks = batch
    ? { text: batch, tone: run?.state === 'queued' ? ('muted' as const) : ('running' as const) }
    : v.checks === 'running' && run?.state === 'queued' && run.waiting === 'accept'
      ? { text: 'changed, accept them', tone: 'warn' as const }
      : v.checks === 'running' && run?.state === 'queued' && run.waiting === 'machine'
      ? { text: 'waiting for the machine', tone: 'muted' as const }
      : v.checks === 'pending' && v.retry
        ? { text: v.retry.at > now ? `retry when the machine is quiet, within ${retryIn(v.retry.at, now).slice(3)}` : 'retry soon', tone: 'muted' as const }
        : CHECKS_STEP[v.checks];
  return [
    { name: 'Checks', ...checks },
    { name: 'Review', ...REVIEWER_STEP[v.reviewer] },
  ];
}


/** Why the verification gate does not check this agent's work, and what fixes it (none for the kind of agent). */
export interface GateNotApplying {
  reason: string;
  fix?: 'trust' | 'settings';
}

/**
 * Why the gate does not apply to this agent (main: VerificationService.applies), for Review ›
 * Verification before anything ran. Undefined when it applies (it runs on the next submit), and for a
 * reviewer agent (it is the check). `project` undefined: not known yet (no claim about trust).
 */
export function gateNotApplying(
  agent: Pick<AgentSummary, 'artifactId' | 'workIn' | 'branch' | 'worktreePath' | 'reviewOf'>,
  project: { trusted: boolean } | undefined,
  steps: { checks: boolean; reviewer: boolean } | undefined,
): GateNotApplying | undefined {
  if (agent.reviewOf !== undefined) return undefined;
  if (agent.artifactId !== undefined || agent.workIn === 'artifact-folder')
    return { reason: 'oIDE verifies the work of branch agents only; this agent edits an artifact, so nothing is checked before review.' };
  if (agent.workIn ? agent.workIn === 'project-folder' : !agent.branch && Boolean(agent.worktreePath))
    return { reason: 'oIDE verifies the work of branch agents only; this agent works in the project folder, so nothing is checked before review.' };
  // No branch or worktree yet (still starting): nothing to say until it has one.
  if (!agent.branch || !agent.worktreePath) return undefined;
  // Main's order: both steps off first (trusting the project would not be enough then).
  if (steps && !steps.checks && !steps.reviewer) return { reason: 'Verification is off: switch on the checks or the reviewer and oIDE checks the work before review.', fix: 'settings' };
  if (project && !project.trusted) return { reason: 'Verification runs only in trusted projects: trust this project and oIDE checks the work before review.', fix: 'trust' };
  return undefined;
}
