## [2026-12-01] build | Reviewer agents: an independent read-only review with a verdict

Review › Request a review starts a second agent, the reviewer (`spec.reviewOf`, set by main's
`ReviewerService` only), that reads the builder's branch in a throwaway worktree and hands one verdict
(`submit_verdict`: pass or fail, summary, findings by severity) after reading the change with
`review_diff`. Read-only in layers: `--tools Read,Grep,Glob,ToolSearch`, a short allow list, a deny list,
manual mode with an automatic deny of every permission request, no project settings or MCP servers.
Findings become reviewer comments (store migration 5) or lines of the verdict summary; the verdict sits
on the builder (`AgentSummary.reviewVerdict`) with a fingerprint for "Changed since this review". A
verdict never merges anything; a prompt injection can make a review dishonest. Claude Code only for now.
New telemetry event `review_agent_run`, setting `agents.verification.reviewerModel`, IPC
`review.requestReview` / `review.reviewerState` / `review.commentsChanged`. Decision:
[ADR 0034](../../adr/0034-reviewer-agents.md). Pages: [verification](../pages/verification.md) (new),
[mcp-server](../pages/mcp-server.md), [agent-supervisor](../pages/agent-supervisor.md),
[screen-review](../pages/screen-review.md), [screen-wall](../pages/screen-wall.md),
[storage](../pages/storage.md), [security](../pages/security.md), [telemetry](../pages/telemetry.md).
