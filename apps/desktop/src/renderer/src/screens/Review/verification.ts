/**
 * The verification gate (ADR 0036, wiki verification.md): words for `AgentSummary.verification`,
 * shared by the Wall tile (badge, steps line) and Review › Verification. Pure: no React, no stores.
 */
import type { AgentVerification } from '@oide/protocol';
import type { BadgeTone } from '@oide/ui';

/** "Round 2 of 3" (send-backs so far, of the bound); "First pass" before anything was sent back. */
export function roundText(v: Pick<AgentVerification, 'round' | 'maxRounds'>): string {
  return v.round === 0 ? 'First pass' : `Round ${v.round} of ${v.maxRounds}`;
}

export interface VerificationBadge {
  label: string;
  tone: BadgeTone;
  /** Tooltip: the round, and the reason when there is one. */
  title: string;
}

/** The Wall badge: Checking, In review, Fixing checks / Fixing review findings, Verified, Gate failed. */
export function verificationBadge(v: AgentVerification): VerificationBadge {
  const title = [roundText(v), v.reason].filter(Boolean).join('. ');
  switch (v.state) {
    case 'checking':
      return { label: 'Checking', tone: 'review', title };
    case 'reviewing':
      return { label: 'In review', tone: 'review', title };
    case 'fixing':
      return { label: v.fixing === 'review' ? 'Fixing review findings' : 'Fixing checks', tone: 'warn', title };
    case 'verified':
      return { label: 'Verified', tone: 'ok', title };
    case 'failed':
      return { label: 'Gate failed', tone: 'warn', title };
    case 'needs-person':
      return { label: 'Checked, needs a person', tone: 'warn', title };
  }
}

/** The gate is still at work (checking, reviewing, or waiting on the agent's fix): a user message stops it. */
export function isGateRunning(v: Pick<AgentVerification, 'state'> | undefined): boolean {
  return v?.state === 'checking' || v?.state === 'reviewing' || v?.state === 'fixing';
}

export type StepTone = 'ok' | 'bad' | 'running' | 'muted';

const CHECKS_STEP: Record<AgentVerification['checks'], { text: string; tone: StepTone }> = {
  pending: { text: 'waiting', tone: 'muted' },
  running: { text: 'running', tone: 'running' },
  passed: { text: 'passed', tone: 'ok' },
  failed: { text: 'failed', tone: 'bad' },
  skipped: { text: 'skipped', tone: 'muted' },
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

/** The two steps of a pass with their outcome: Checks (passed…) and Review (pass, off…). */
export function verificationSteps(v: Pick<AgentVerification, 'checks' | 'reviewer'>): Array<{ name: 'Checks' | 'Review'; text: string; tone: StepTone }> {
  return [
    { name: 'Checks', ...CHECKS_STEP[v.checks] },
    { name: 'Review', ...REVIEWER_STEP[v.reviewer] },
  ];
}
