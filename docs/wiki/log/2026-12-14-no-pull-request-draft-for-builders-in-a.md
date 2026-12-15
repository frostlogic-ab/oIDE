## [2026-12-14] build | No pull request draft for builders in a Merge-into-main project

Card "Do not ask builders for a pull request draft in a Merge-into-main project". In a project whose How work lands is
Merge into main the local merge queue lands the work and oIDE opens no pull request, so the `prContract` lines (look up
the project's PR rules, pass a `pr` draft in `submit_for_review`) cost every builder tool calls for a draft nobody read.

- `LaunchContext.prDraft` (default true) and `SettingsProvider.prDraft`, asked by the supervisor at every launch (a
  failure keeps the lines); main's `prDraftFor` says false for `landingModeOf(...) === 'merge_main'`. `oideContract`
  then leaves out the two lines for Claude Code, Antigravity and Codex builders. Manual and Pull request projects get
  them word for word as before; reviewers, planners and artifact agents are unchanged.
- `submit_for_review` already accepts no `pr`; Open PR by hand still drafts from the template or a plain draft
  (`composePr`). A change of mode reaches an agent at its next launch, with no notice to working agents. No new telemetry.

Pages: [agent-supervisor](../pages/agent-supervisor.md), [verification](../pages/verification.md) › How work lands.
