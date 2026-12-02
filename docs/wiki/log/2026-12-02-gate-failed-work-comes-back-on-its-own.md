## [2026-12-02] build | Gate failed work comes back on its own when main moves

The flaky-tests fix landed on main at 13:34; the 8 cards that had ended Gate failed because of main's suite
waited until a person asked each agent to merge main and submit again (14:32 to 14:45), and every one then
passed first time with no change to the feature. The line knew why they failed and when that changed.

Now a failed gate whose failure was not the branch's keeps `AgentVerification.mainRetry` (`no-change`:
every check-failure round answered with no change, main merged in cleanly counting as none; the schema
also takes `base-failing` and `environment` for the cards that detect those). The keep-current round,
whatever its setting, merges a new head of what the branch lands on into such a branch when clean (never a
rebase or push) and runs the gate again from the checks with a fresh round budget, once per head (kept in
memory and on the failed state). The same checks failing again sends nothing back and stays quiet; a
conflict is Ask to resolve, a gated round under Autopilot. The card gets one oIDE comment, "Main moved
(<sha7>): checking again". `verification_gate.trigger` gains `main_moved`; flow numbers do not count it as
a submission. Decision: ADR 0036 amendment (2026-12-02, gate failed work comes back when main moves).

Pages: [verification](../pages/verification.md#gate-failed-work-comes-back-when-main-moves),
[git-worktrees](../pages/git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent),
[autopilot](../pages/autopilot.md#gate-failed-work-comes-back-when-main-moves),
[telemetry](../pages/telemetry.md).
