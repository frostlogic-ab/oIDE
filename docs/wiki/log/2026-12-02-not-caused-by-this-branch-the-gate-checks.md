## [2026-12-02] build | Not caused by this branch: the gate checks main before sending work back

8 cards ended "Gate failed after 3 rounds" today on failures main had too (timeouts and EPERM in files no
branch touched); every builder spent its rounds saying so. Now the gate tells the branch's failures from
the base's itself ([verification](../pages/verification.md#not-caused-by-this-branch-the-base-comparison),
[ADR 0036 amendment](../../adr/0036-verification-gate.md)).

- `BaseChecksService` (`services/base-checks.ts`): failed gate checks run once on the merge-base with
  main, in a throwaway detached worktree, one base run at a time, cached per base commit and check, so
  agents on the same main share one run. It also remembers what main fails per project.
- The gate: all failed checks fail on main too → new state `base-failing` ("Main fails this check too"),
  nothing sent, no round used, looked at again when the worktree changes. Mixed → only the branch's go
  back (`mainFails` names the rest). A no-change answer is not counted and never reruns the same checks.
- Autopilot holds starts while main fails a declared check (`main_failing`, Settings › Agents ›
  Autopilot, on by default); the status bar says "Autopilot holding: main fails Test"
  ([autopilot](../pages/autopilot.md#the-governor-hard-rule-6)).
- Flow: `not_branch` events (store migration 10), shown per week on Usage › Flow. Telemetry:
  `verification_gate` gains `base_failing` (outcome and boolean), `autopilot_start` the reason
  `main_failing` ([telemetry](../pages/telemetry.md)).
