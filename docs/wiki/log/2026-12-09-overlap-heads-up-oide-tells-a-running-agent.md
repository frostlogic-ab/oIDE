## [2026-12-09] build | Overlap heads-up: oIDE tells a running agent once when another agent changes the same files

The `peers` tool only helps when an agent calls it, so oIDE now pushes the signal itself, with no model call.
`OverlapNoticeService` (main) recomputes each project's changed-file overlaps with the peer service (no
`git merge-tree`) when an agent's turn ends, after one of its commits, and at most every 2 minutes while one
of them runs. A new overlap goes, once per agent pair and file, as an `oide-notice` `UserMessage` through
`supervisor.send`, only to an agent that is running (mid-turn: no wake-up, no Max running slot), at most 3
per agent, never to reviewers, planners, artifact agents or untrusted projects. The text is at most 600
characters, framed as from oIDE, not the user. Focus shows it as one small oIDE line with the message behind
**Show message**. New setting Settings › Agents › Tell agents when they change the same files
(`agents.collaboration.overlapNotices`, on) and event `overlap_notice_sent` (bucketed file count).

Pages: [agent-supervisor](../pages/agent-supervisor.md#overlap-notices), [screen-focus](../pages/screen-focus.md),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
