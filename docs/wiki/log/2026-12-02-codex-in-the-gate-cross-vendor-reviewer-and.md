## [2026-12-02] decision | Codex in the gate: cross-vendor reviewer and Autopilot starts

Cross-vendor review was built for two CLIs; Codex is the third ([ADR 0034 amendment
2026-12-02](../../adr/0034-reviewer-agents.md)).

- `agents.verification.reviewerCli` gains `codex`. `other` ("Another CLI") now tries the CLIs in a preference order
  the user sets (`reviewerOrder`, Settings › Agents › Order to try; default Claude Code, Antigravity, Codex, which
  keeps the two-vendor behaviour), skipping the builder's own, and takes the first that is found, not signed out and
  not out of quota. Every CLI it skipped says why in the verdict; with none, the builder's own CLI reviews as before.
  See [verification](../pages/verification.md#cross-vendor-review).
- A Codex reviewer is read-only by construction: Codex's read-only sandbox, oIDE declining its file changes,
  only `review_diff` and `submit_verdict` allowed, everything else denied without a prompt; apps, plugins, hooks,
  subagents, browser, computer use, image generation and web search off; the user's own Codex MCP servers switched off
  for its thread; a branch with `.codex/` never reviewed by Codex. Recorded on real codex 0.172.0
  (`tools/codex-fixtures/fixtures/real-review.jsonl`) and replayed in the driver and integration tests. See
  [verification](../pages/verification.md#a-codex-reviewer) and [codex](../pages/codex.md).
- The governor reads Codex's usage windows for its usage-ceiling line and its sign-in for `signed_out`, for
  Autopilot and scheduled Codex starts; Antigravity still reports no windows. See [autopilot](../pages/autopilot.md).
- Fixed on the way: the reviewer's CLI check asked the Claude Code CLI about Codex.
- Telemetry: `review_agent_run` gains `provider` (claude, antigravity, codex); `agents.verification.reviewerOrder`
  joins the allow-listed setting keys. See [telemetry](../pages/telemetry.md).
- Pages touched: [verification](../pages/verification.md), [codex](../pages/codex.md),
  [autopilot](../pages/autopilot.md), [screen-settings](../pages/screen-settings.md),
  [telemetry](../pages/telemetry.md).
