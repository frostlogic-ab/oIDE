/**
 * What a person can do about an Autopilot hold: one function from the hold to its action, which the board header draws as
 * a link beside the line that names the hold (`AutopilotBar.tsx`, wiki autopilot.md › UI). A hold without an action ends
 * by itself; its tooltip (`AUTOPILOT_HOLD_TIPS`) says so.
 */
import { autopilotAccountText, type AutopilotBoardStatus, type AutopilotHoldReason, type AutopilotSignedOut } from '@oide/protocol';
import type { SettingsAnchor } from '../stores/router';

export type AutopilotHoldAction =
  /** Resume Autopilot, which is paused for every board at once. */
  | { kind: 'resume'; label: string; title: string }
  /** Settings › Agents at the limit that holds. */
  | { kind: 'limit'; anchor: SettingsAnchor; label: string; title: string }
  /** The CLI's own sign-in, in the sign-in terminal (hard rule 2). */
  | { kind: 'sign-in'; signedOut: AutopilotSignedOut; label: string; title: string }
  | { kind: 'trust'; label: string; title: string }
  | { kind: 'check-main'; label: string; title: string };

const limit = (anchor: SettingsAnchor, setting: string): AutopilotHoldAction => ({ kind: 'limit', anchor, label: 'Change the limit', title: `Open "${setting}" in Settings › Agents` });

export function autopilotHoldAction(reason: AutopilotHoldReason, status: Pick<AutopilotBoardStatus, 'signedOut'> = {}): AutopilotHoldAction | undefined {
  switch (reason) {
    case 'paused':
      return { kind: 'resume', label: 'Resume all boards', title: 'Autopilot is paused on every board. This resumes it on every board, not only this one.' };
    case 'no_slot':
      return limit('max-running', 'Max agents running at once');
    case 'usage_ceiling':
      return limit('usage-ceiling', 'Hold starts at plan usage');
    case 'daily_cap':
      return limit('starts-per-day', 'Starts per board per day');
    case 'review_wip':
      return limit('review-wip', 'Hold starts when agents wait for you');
    case 'gate_reserve':
      return limit('gate-reserve', 'Keep running slots free for work being verified');
    case 'signed_out': {
      // An older main does not say which CLI: then there is nothing to open, and no CLI to name.
      const { signedOut } = status;
      if (!signedOut) return undefined;
      return { kind: 'sign-in', signedOut, label: `Sign in to ${autopilotAccountText(signedOut)}`, title: "Open the CLI's own sign-in in a terminal" };
    }
    case 'untrusted':
      return { kind: 'trust', label: 'Trust this project…', title: "Open the project's trust switch in Settings" };
    case 'main_failing':
      return { kind: 'check-main', label: 'Check main again', title: 'Fetch main, run the failing check on it now, and start again if it passes' };
    // These end by themselves: at the reset, once a card is ready, once triage is done.
    case 'rate_limited':
    case 'nothing_eligible':
    case 'triaging':
      return undefined;
  }
}
