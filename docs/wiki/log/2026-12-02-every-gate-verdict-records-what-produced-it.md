## [2026-12-02] build | Every gate verdict records what produced it

A verdict that looked wrong ("Verified · checks skipped" where checks were expected) could not be traced:
nothing on the card or in Review said which oIDE version ran the gate, which checks list it used and
whether that list was accepted, or which reviewer CLI judged it. After an update or a list change, old and
new verdicts looked the same.

- `AgentVerification.producedBy` (`GateProducedBy`): the oIDE version, the checks list's sha256 with its
  source (main checkout or default branch's commit) and acceptance, and the reviewer CLI with the version
  oIDE detected for it. Set by `VerificationService` at each pass; `checks.planned` returns the list it
  read, and `ReviewerService` names the CLI on `onEnded`. A clean main merge that keeps the review keeps
  the earlier reviewer ([verification](../pages/verification.md#what-produced-the-verdict-producedby)).
- One line, "oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3": under the verdict in
  [Review](../pages/screen-review.md#verification), and at the end of the card's gate comment
  ("Verdict by …").
- Flow: gate ends keep the oIDE version and a 12-character checks-list hash (migration 10). Usage › Flow
  splits first-pass yield by oIDE version and by checks list and filters the card to one version
  (`usage.stats { oideVersion }`) ([screen-usage](../pages/screen-usage.md#flow)).
- Telemetry: no new event; the oIDE version is already session data, and the hash and the reviewer's
  version stay local ([telemetry](../pages/telemetry.md)).
