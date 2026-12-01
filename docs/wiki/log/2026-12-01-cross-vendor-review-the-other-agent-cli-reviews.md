## [2026-12-01] decision | Cross-vendor review: the other agent CLI reviews the work

Reviewer agents ([ADR 0034](../../adr/0034-reviewer-agents.md), amended) now run on either CLI, and by
default on the *other* one: Antigravity reviews Claude Code work, Claude Code reviews Antigravity work.
Settings › Agents › Verify work before review › Reviewer (`agents.verification.reviewerCli`: other, same,
claude, antigravity). When the chosen CLI is not found, signed out, out of quota, or the branch ships agy's
workspace hooks or MCP config, the builder's own CLI reviews and the verdict says why
(`ReviewVerdict.fallbackReason`); a cross-vendor reviewer that errors or is rate-limited hands the review over
once. An Antigravity reviewer runs in Plan, with oIDE's two reviewer tools and `read_file` allowed and
`write_file`, `edit_file` and `run_command` denied without a prompt; agy edits without asking, so its throwaway
worktree and branch are what keep its edits away from the builder. Recorded on real agy 1.5.21
(`real-review.jsonl`, `record.mjs review`) and replayed in the supervisor and integration tests; an opt-in
conformance test runs it against the real agy. Telemetry: `review_agent_run` gains `reviewer` and `fallback`.

Pages: [verification](../pages/verification.md#cross-vendor-review), [antigravity](../pages/antigravity.md),
[screen-settings](../pages/screen-settings.md), [screen-review](../pages/screen-review.md),
[screen-wall](../pages/screen-wall.md), [telemetry](../pages/telemetry.md).
