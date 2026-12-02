## [2026-12-02] build | Board changes reach the running agent

The board now reaches the agents it drives. A person who moves a card with a live agent into a closed
column (a done column that is not the merged one, e.g. Won't do) or deletes it is asked "Stop the agent
working on this card?" (Stop preselected for Autopilot agents); Stop keeps the worktree and the Wall
says why it stopped (`agents.stopForCard`, `AgentSummary.stoppedFor`). Landing and auto-merge refuse
work whose card is in Won't do (`landing.cardClosed`). A card the person edits after its agent started
shows "The card changed since this agent started" in Focus and Review with **Send the changes**
(`CardChangeService`, `agents.sendCardChanges`), which sends the diff of title, description and criteria;
the reviewer then judges the criteria that were sent. Edits by agents or pulls only show the note. New
telemetry event `board_change_reached_agent`. Pages: [kanban-boards](../pages/kanban-boards.md),
[autopilot](../pages/autopilot.md), [verification](../pages/verification.md),
[telemetry](../pages/telemetry.md).
