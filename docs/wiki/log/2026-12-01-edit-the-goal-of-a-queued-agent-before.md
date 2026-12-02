## [2026-12-01] build | Edit the goal of a queued agent before it starts

An agent waiting behind Max running showed an empty transcript and a disabled composer: its goal was not
visible and could not be changed until it got a slot (title, mode and the Antigravity model already could).
Focus now shows a "Waiting for a free slot" card above the composer with the goal it will start with and
Edit goal, saved through the new `agents.setGoal`, plus the model and effort pickers of the artifact agent panel
(moved to the shared `components/ModelPickers.tsx`). An open edit survives switching agents; if the agent starts
first, the edit is dropped with a toast. `Supervisor.setGoal` accepts the edit only while the
agent is queued (or paused while queued) and never launched (no worktree, no process, goal never sent) and never for a reviewer;
a stand-in title follows the new goal; main stores the spec at once so a restart keeps the edit, and tracks
`agent_goal_edited` (one boolean, never the goal). Pages: [screen-focus](../pages/screen-focus.md),
[agent-supervisor](../pages/agent-supervisor.md), [telemetry](../pages/telemetry.md).
