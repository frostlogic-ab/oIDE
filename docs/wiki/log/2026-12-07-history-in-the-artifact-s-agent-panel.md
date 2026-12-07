## [2026-12-07] build | History in the artifact's Agent panel

The Agent panel showed only the artifact's newest live agent: after **New conversation** the earlier one was
gone from the artifact (and, since the Wall amendment, from the Wall too), every conversation was titled
"Edit <artifact>", New conversation was disabled while the agent worked, and Plan with an agent refused a
board with a live chat (`busy`, "archive it, then plan again").

- **History** (clock icon, Ctrl/Cmd+Shift+H, `artifacts.agentHistory`) lists the artifact's conversations,
  newest first: title, Live / Idle / Ended, started and last active, model, the versions it wrote ("v12–v15",
  from each version's `agent:<id>` author) with Compare (the version before its first write against its
  last), and Delete for an ended one. Arrow keys, Home / End, Enter and Esc work.
- An ended conversation opens read-only with **Continue this conversation**: the current one ends first
  (asked when it works), then `agents.unarchive`; the CLI resumes the same session in the same scratch folder.
  Undo swaps back.
- `agents.listArchived` takes `artifactId` (only that artifact's ended conversations).
- Titles come from the first line of the first message (60 characters at most).
- New conversation works at any time (a working agent is stopped after a confirm).
- `artifacts.planBoard` ends an idle chat itself (it stays in History); one mid-turn is refused unless `stop`,
  which the dialog offers as **Stop and plan**.
- Telemetry: `agent_unarchived { artifact }`, `board_plan_started { replaced }`.

Pages: [../pages/artifacts.md](../pages/artifacts.md), [../pages/screen-artifacts.md](../pages/screen-artifacts.md),
[../pages/kanban-boards.md](../pages/kanban-boards.md), [../pages/telemetry.md](../pages/telemetry.md).
