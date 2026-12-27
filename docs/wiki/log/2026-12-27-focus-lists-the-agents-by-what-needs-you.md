## [2026-12-27] build | Focus lists the agents by what needs you and by step

Focus's agent list was six cards; it now shows about thirty agents as the line's one-line rows, in the oIDE Design's
groups with counts. Described in [screen-focus › The agent list](../pages/screen-focus.md#the-agent-list).

- `lineGroups` in `lib/line.ts` decides groups and order ([screen-wall › The line](../pages/screen-wall.md#the-line)).
  "Needs you" is `isNeedsYou`, so the group and the N key never disagree.
- `LineRow` and `StatusMark` moved to `components/`, shared by the Line and Focus. `sortAgentList`, `agentRank` and
  `agentListLine` are gone.
- The list is one flat list, kept outside the per-agent body: a row keeps its focus, menu and tree when its agent changes
  group, and the list keeps its scroll position.
- Back and Esc return to the view of the Agents screen the person left; the button says "The line" when it is that one.
- Background command rows got a right-click menu (Open, Stop, Copy): a new `context_menu_opened` surface,
  `background_command` ([telemetry](../pages/telemetry.md)).
