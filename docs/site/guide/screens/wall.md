# Wall

The main screen: every agent across every open project. The switch next to the title picks the view: **Line**
(the default), **Tiles** or **Archived**. The Projects sidebar is on the left in all three.

## Layout

- **Projects sidebar.** "All projects" and each open project with its agent count, then one row per
  agent with a status dot (click to select its tile, or its row on the line). The + opens the **New project** dialog (open a folder, clone a repository, or create a new one). Once added, the project's settings
  open on its [setup list](/guide/getting-started#its-setup-list). Clicking a project sets
  the shared scope. An icon on a project's row means an extension is working on it (spinner), needs you
  (amber) or failed (red). Hover it to read why; click it to open **Settings › Extensions**. Right-click a
  project for its menu: a new agent, git, a terminal, and what extensions add. With
  [SpannerCG](/guide/spannercg#the-project-s-menu) on, that is **Set up spannercg**, and once there is an index, sync, rebuild,
  status and remove.
- **Header row.** Filter chips **All / Needs you / Running / Review** with counts, **Next that needs
  you**, and **Spawn agent**.
- **Tiles.** A responsive grid of agent tiles.
- **Artifacts aside** (wide windows only). The three newest artifacts in scope and which agents use
  them.

Without a project, the middle offers the same three ways to add one. While steps of
[setup](/guide/getting-started#skip-it-and-come-back) are open, **Setup, 2 of 6 done** in the status bar goes on with them; the × hides it.

## A tile

The header shows `project · branch`, the status (for example "Running · 14m", "Needs permission",
"Has a question", "Turn ended", "Waiting on a job", "Ready for review", "Paused by plan limit", "Queued", "Error") and the **context
ring**. The title carries a mode badge when the agent's mode differs from your default mode; Bypass
always shows as a red warning badge.

The body depends on the state:

| State | Body | Actions |
| --- | --- | --- |
| Working | The last few activity lines ("Read src/x.ts", "Run npm test", subagent lines, `+n -n`) | Open; Resume when paused or stopped |
| Needs permission | Who asks (the lead or a named subagent) and exactly what: the command, path or URL | **Allow once**, **Always in &lt;project&gt;**, **Deny**, Open |
| Has a question | The agent's last message | Inline reply box |
| Turn ended | The agent's last message; it asked nothing, so it is not under Needs you | Inline reply box |
| Waiting on a job | The agent's last message; a command it started still runs in the background | Inline reply box |
| Ready for review | The agent's summary and diff stat | **Review diff**, **Open PR** (when `gh` is set up) |
| Ready for review (artifact agent) | What it changed and, for an artifact stored in the repository, how many files are uncommitted | **Open artifact**, **Commit** (only the artifact's folder), Archive |
| Queued | "Waiting for a free slot", and a link to the limit in Settings > Agents | Open |
| Rate limited | The reset time; oIDE does not retry on its own | Resume (manual) |
| Error | The exit code and the last error line | Resume (restarts the session with `--resume`) |

**Subagent chips** show one chip per subagent: the dot is its status, the letter its model (H, S, O,
F). The summary reads like "2 of 3 running" or "1 needs you". Click a chip to open that subagent in
Focus.

**Context ring.** How full the agent's context window is. It turns amber at the warning level and
red with "/compact suggested" at the compact level (both in Settings > Agents). Clicking it asks
"Compact this session?"; oIDE never compacts without your confirmation.

## The line

One short row per agent, in five columns by the step its work is in: **Queued**, **Working**, **Checking**, **Ready to
merge** and **Landed today**. About thirty agents fit on one screen, and the counts show where work piles up. In
Working, what needs you comes first. While agents are queued, that column says how many run out of how many may, with a
link to change the limit.

Point at a row, or move to it with the keyboard, to read its status and what the agent does or asks. Click it to open
Focus; right-click it for the same menu as a tile. The Projects sidebar works as it does on
Tiles: + adds a project, and a click on a project shows only its agents. The picker next to the switch does the same.

## Keys

They work on tiles and on the line's rows.

| Key | Action |
| --- | --- |
| J / K | Focus the next / previous tile |
| N | Focus the next tile that needs you (widens the filter if needed) |
| Y / D | Allow once / deny the focused tile's prompt |
| Enter | Open the focused tile in Focus |
| Esc | Clear the selection |

Details: [screen-wall](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/screen-wall.md) in the wiki.
