import { describe, expect, it } from 'vitest';
import { AUTOPILOT_HOLD_REASONS, AgentVerification, autopilotHoldText, type AutopilotHoldReason } from '@oide/protocol';
import { autopilotHoldAction } from './autopilotHold';
import { APPROVAL_TIPS, AUTOPILOT_HOLD_TIPS, GATE_TIPS, NEXT_CHIP_HELD_TIP, NEXT_CHIP_TIP, nextChipTip, approvalTip, blockedTip, gateTip, needsPersonTip, reviewerTip, startedByAutopilotTip, startedByScheduleTip, verdictTip, type ApprovalState } from './badgeTips';
import { formatResetWhen } from './format';

/** Every line is real text: no blanks, no "undefined" or "NaN" from a missing number. */
function expectWords(lines: string[]) {
  expect(lines.length).toBeGreaterThan(0);
  for (const l of lines) {
    expect(l.trim().length).toBeGreaterThan(0);
    expect(l).not.toMatch(/undefined|NaN|null/);
  }
}

describe('badge tooltips: one source of wording', () => {
  it('every verification gate state has its tip and tooltip text (a new state cannot ship without it)', () => {
    const states = AgentVerification.shape.state.options;
    expect(Object.keys(GATE_TIPS).sort()).toEqual([...states].sort());
    for (const state of states) {
      expect(GATE_TIPS[state].title).toBeTruthy();
      const lines = gateTip({ state, round: 1, maxRounds: 3 });
      expectWords(lines);
      expect(lines).toEqual(['Round 1 of 3.', GATE_TIPS[state].body]);
    }
  });

  it('the gate tooltip keeps the round and the reason', () => {
    expect(gateTip({ state: 'checking', round: 0, maxRounds: 3 })[0]).toBe('First pass.');
    expect(gateTip({ state: 'failed', round: 3, maxRounds: 3, reason: 'The checks still fail after 3 rounds of fixes.' })[0]).toBe('Round 3 of 3. The checks still fail after 3 rounds of fixes.');
    expect(gateTip({ state: 'failed', round: 3, maxRounds: 3, reason: 'No verdict' })[0]).toBe('Round 3 of 3. No verdict.');
  });

  it('every approval state maps to tooltip text', () => {
    const states: ApprovalState[] = ['approved', 'changed', 'none'];
    expect(Object.keys(APPROVAL_TIPS).sort()).toEqual([...states].sort());
    for (const s of states) {
      expect(APPROVAL_TIPS[s].title).toBeTruthy();
      expectWords(approvalTip(s));
    }
    expect(approvalTip('changed')[0]).toBe('Changed since you approved it.');
  });

  it('every Autopilot hold reason maps to tooltip text, with its number when there is one', () => {
    expect(Object.keys(AUTOPILOT_HOLD_TIPS).sort()).toEqual([...AUTOPILOT_HOLD_REASONS].sort());
    for (const reason of AUTOPILOT_HOLD_REASONS) {
      expectWords(AUTOPILOT_HOLD_TIPS[reason]({}));
      expectWords(AUTOPILOT_HOLD_TIPS[reason]({ usage: 0.84, usageCeiling: 0.8, startsToday: 20, startsPerDay: 20, reviewWip: 5, maxRunning: 3 }));
    }
    expect(AUTOPILOT_HOLD_TIPS.usage_ceiling({ usage: 0.84, usageCeiling: 0.8 })[0]).toBe('Plan usage 84%, ceiling 80%.');
    expect(AUTOPILOT_HOLD_TIPS.usage_ceiling({})[0]).toBe('Plan usage is at or above the ceiling of 80%.');
    expect(AUTOPILOT_HOLD_TIPS.daily_cap({ startsToday: 20, startsPerDay: 20 })[0]).toBe('20 of 20 starts used today.');
    expect(AUTOPILOT_HOLD_TIPS.review_wip({ reviewWip: 5 })[0]).toBe('5 or more Autopilot agents wait for you.');
    expect(AUTOPILOT_HOLD_TIPS.no_slot({ maxRunning: 3 })[0]).toContain('Max running 3');
    expect(AUTOPILOT_HOLD_TIPS.gate_reserve({ maxRunning: 4 })[0]).toContain('kept free (Max running 4) for work whose checks are running');
    expect(AUTOPILOT_HOLD_TIPS.main_failing({ mainFailing: 'Test' })[0]).toBe("Main fails Test, one of the project's checks.");
    // No answer on main's tip twice: the hold is about the machine, not the code.
    expect(AUTOPILOT_HOLD_TIPS.main_failing({ mainFailing: 'Build', mainUnknown: 'setup' })).toEqual([
      "oIDE could not run Build on main: the project's setup (.oide/setup) failed.",
      'The hold is about this machine, not the code. Fix that, then Check main again.',
    ]);
  });

  it('every hold has an action beside the line, or a text that says it ends by itself', () => {
    const signedOut = { provider: 'codex' as const, label: 'Codex' };
    const none: string[] = [];
    for (const reason of AUTOPILOT_HOLD_REASONS) {
      const action = autopilotHoldAction(reason, reason === 'signed_out' ? { signedOut } : {});
      if (action) expectWords([action.label, action.title]);
      else {
        none.push(reason);
        expect(AUTOPILOT_HOLD_TIPS[reason]({}).join(' '), reason).toMatch(/on (its|their) own/);
      }
    }
    expect(none).toEqual(['rate_limited', 'nothing_eligible', 'triaging']);
  });

  it('a limit opens the setting it names, and Resume says it is for every board', () => {
    const anchor = (r: AutopilotHoldReason) => {
      const a = autopilotHoldAction(r);
      return a?.kind === 'limit' ? a.anchor : undefined;
    };
    expect([anchor('no_slot'), anchor('usage_ceiling'), anchor('daily_cap'), anchor('review_wip'), anchor('gate_reserve')]).toEqual(['max-running', 'usage-ceiling', 'starts-per-day', 'review-wip', 'gate-reserve']);
    expect(autopilotHoldAction('paused')).toMatchObject({ kind: 'resume', label: 'Resume all boards' });
  });

  it('signed out names the CLI that is signed out, and none when it is not known', () => {
    expect(AUTOPILOT_HOLD_TIPS.signed_out({ signedOut: { provider: 'codex', label: 'Codex' } })).toEqual(['Codex is not signed in, so every start would fail.', 'Sign in from Settings › Codex.']);
    expect(AUTOPILOT_HOLD_TIPS.signed_out({ signedOut: { provider: 'claude', label: 'Work' } })[0]).toBe('Work (Claude Code) is not signed in, so every start would fail.');
    expect(AUTOPILOT_HOLD_TIPS.signed_out({}).join(' ')).not.toMatch(/Claude|Codex|Antigravity/);
    expect(autopilotHoldText('review_wip')).toBe('too many agents wait for you');
    expect(autopilotHoldText('review_wip', { waiting: { count: 1, limit: 1 } })).toBe('1 agent waits for you (limit 1)');
    expect(autopilotHoldText('signed_out')).toBe('the agent CLI is not signed in');
    expect(autopilotHoldText('signed_out', { signedOut: { provider: 'codex', label: 'Codex' } })).toBe('Codex is not signed in');
    // Nothing to open while main does not say which one.
    expect(autopilotHoldAction('signed_out')).toBeUndefined();
  });

  it('a hold that is known to end says when, while that is ahead', () => {
    const until = Date.now() + 2 * 3_600_000;
    for (const reason of ['rate_limited', 'usage_ceiling'] as const) {
      expect(AUTOPILOT_HOLD_TIPS[reason]({ until }).join(' ')).toContain(`at ${formatResetWhen(until)}`);
      expect(AUTOPILOT_HOLD_TIPS[reason]({ until: Date.now() - 1 })).toEqual(AUTOPILOT_HOLD_TIPS[reason]({}));
    }
  });

  it('the Next chip promises a start only while a slot or the plan holds it', () => {
    for (const reason of [undefined, 'no_slot', 'gate_reserve', 'rate_limited', 'usage_ceiling'] as const) expect(nextChipTip(reason)).toBe(NEXT_CHIP_TIP.body);
    for (const reason of ['paused', 'untrusted', 'signed_out', 'daily_cap', 'review_wip', 'nothing_eligible'] as const) expect(nextChipTip(reason)).toBe(NEXT_CHIP_HELD_TIP);
  });

  it('keeps the specifics: file count, reviewer and builder, verdict summary, card title, blockers by title and column', () => {
    expect(needsPersonTip(1)[0]).toBe("1 changed file always needs a person's review.");
    expect(needsPersonTip(2)[0]).toBe("2 changed files always need a person's review.");
    expect(needsPersonTip(2)[1]).toBe(GATE_TIPS['needs-person'].body);
    expect(needsPersonTip(1, '.oide/checks.json')).toEqual(["1 changed file always needs a person's review.", 'Paths: .oide/checks.json.', GATE_TIPS['needs-person'].body]);
    expect(reviewerTip('antigravity', 'Fix login')[0]).toBe('A read-only Antigravity reviewer for Fix login.');
    expect(verdictTip({ result: 'fail', summary: 'Two tests are missing.', provider: 'claude' })).toEqual(['Reviewed by Claude Code.', 'Two tests are missing.', 'Open Review to read each finding.']);
    expect(verdictTip({ result: 'pass', summary: '   ', provider: 'claude' })).toHaveLength(2);
    // A resolution review (ADR 0036) says what it covered.
    expect(verdictTip({ result: 'pass', summary: 'Both rows kept.', provider: 'claude', resolution: { files: ['a.md'], featureReviewedAt: 'abcdef1234567890abcdef1234567890abcdef12' } })[1]).toBe('Resolution reviewed (1 file); feature reviewed at abcdef1.');
    // A follow-up review after a send-back (ADR 0034 amendment 2026-12-14) says how many earlier findings it checked.
    expect(verdictTip({ result: 'pass', summary: 'Fixed.', provider: 'claude', followUp: { of: 'a'.repeat(40), findings: 3 } })[1]).toBe('Follow-up review: 3 earlier findings checked.');
    expect(verdictTip({ result: 'pass', summary: 'Fixed.', provider: 'claude', followUp: { of: 'a'.repeat(40), findings: 1 } })[1]).toBe('Follow-up review: 1 earlier finding checked.');
    expect(startedByAutopilotTip('Dark mode')[0]).toBe('Started by Autopilot for the card Dark mode, which you approved.');
    // Budget per card (ADR 0039): the spend so far, on the Autopilot and schedule badges.
    const budget = { tokens: 1_234_567, workingMs: 40 * 60_000, maxTokens: 2_000_000, maxMs: 3 * 3_600_000, budgets: 1 };
    expect(startedByAutopilotTip('Dark mode', budget).at(-1)).toBe('Spent so far: 1.2M of 2M tokens · 40 min of 3 h.');
    expect(startedByAutopilotTip('Dark mode')).toHaveLength(2);
    expect(startedByScheduleTip(budget)).toEqual(['Started by one of your schedules (Settings › Agents › Schedules), with nobody watching.', 'Spent so far: 1.2M of 2M tokens · 40 min of 3 h.']);
    expect(blockedTip([{ title: 'Schema', column: 'Proposed' }, { title: 'API' }])[0]).toBe('Waiting for Schema (Proposed), API.');
  });
});
