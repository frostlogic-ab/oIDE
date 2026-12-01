## [2026-12-01] query | The biggest missing feature for a software factory

Asked: what is the biggest feature oIDE is missing to become a real software factory and beat the
competition. Answer, filed as [software-factory-gap](../pages/software-factory-gap.md): the line that
takes the person out of the per-piece path (an approved board card becomes a verified pull request on
its own), with a verification gate oIDE runs itself as its core. Today the checks in Review are the
agent's own report, the board is passive, and every agent waits for a person to start, review and
land it. The page compares oIDE station by station with Symphony, Factory Missions, Cursor
Automations, Claude Code's own scheduled tasks, Antigravity 2.0, Conductor, Emdash, Cline Kanban and
Aperant as read that day (sources listed), sketches the feature on parts that exist (board,
`AgentStarterService`, review comments, PR auto-fix, the two agent CLIs) and lists the decisions it
needs. No code changed; nothing is decided. New "Queries" section in the [index](../index.md).

Follow-up the same day: the sketch was split into 17 tickets on a local kanban board ("Software
factory backlog (Autopilot)", all in Proposed), written against the code so agents can pick them up.
The page lists them in build order with their blockers, and the principles they settled: what lets
oIDE act on its own is local to the install, a person's approval is local and tied to the content,
check commands come from the project's main checkout, the reviewer works in a throwaway worktree,
and a verdict never merges anything by itself.
