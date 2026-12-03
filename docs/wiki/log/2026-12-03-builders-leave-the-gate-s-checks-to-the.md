## [2026-12-03] build | Builders leave the gate's checks to the gate

Every gated card ran the full check suite twice: the builder as a final pass (the "Quality gates must
pass" technique, `CLAUDE.md` and card criteria all asked it to), then the gate on submit. Now
`ChecksService.gateChecksFor` decides, at every launch, whether the gate will check this agent's submit
(gate checks on, trusted project, an accepted non-empty `.oide/checks.json` from the main checkout, its
own worktree). When it will, the contract lists the gate's commands and tells the agent not to run them
as a final pass; the merge-before-submit rule and the "Quality gates must pass" technique no longer ask
for them; a check-failure send-back asks to rerun only what failed and names the list the gate runs now.
Otherwise nothing changes; the gate itself never does. No ADR: the technique's behaviour changes only in
its text. See [verification](../pages/verification.md#what-the-builder-is-told-the-gate-runs-the-checks-not-the-builder)
and [autopilot](../pages/autopilot.md#the-start).
