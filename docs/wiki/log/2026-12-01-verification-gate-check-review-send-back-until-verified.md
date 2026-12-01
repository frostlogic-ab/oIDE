## [2026-12-01] build | Verification gate: check, review, send back, until Verified

When a branch agent in its own worktree of a trusted project submits for review, oIDE now checks the
work first: it runs the accepted project checks, then (when Settings turns it on) an independent
reviewer, sends failures back to the agent (new oIDE-only `check-failure` message, or the reviewer's
findings as review feedback), and repeats up to 3 times (1 to 5) until the work is Verified or handed
to the user as failed. The user can take over at any time (message, Stop, Pause, Send feedback, Ask to
resolve). A round is a new queued message, never a retry; a rate-limited agent or account fails the
gate without sending anything (hard rule 6). With no evidence (no checks, reviewer off) there is no
Verified and the ordinary "ready for review" notice fires. Verified is evidence, not proof; nothing
merges or pushes because of it except that PR auto-fix's push now waits for it.

State `AgentSummary.verification`, set by `Supervisor.setVerification`; IPC `verification.changed`;
settings `agents.verification.reviewer` / `maxRounds`; telemetry `verification_gate`. New ADR
[0035](../../adr/0035-verification-gate.md). Pages: [verification](../pages/verification.md),
[screen-wall](../pages/screen-wall.md), [screen-review](../pages/screen-review.md),
[screen-settings](../pages/screen-settings.md), [agent-supervisor](../pages/agent-supervisor.md),
[protocol](../pages/protocol.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md); site guide `worktrees-and-review.md` and the Settings screen page.
