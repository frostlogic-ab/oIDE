# Screen: the Wall (Mission Control)

The main screen, called Agents in the app: every agent across every open project, on [the line](#the-line) or as tiles. Design:
[raw/design/Main.dc.html](../raw/design/Main.dc.html). Code: `apps/desktop/src/renderer/src/screens/Wall/`.
Data: [agent-supervisor](agent-supervisor.md) (statuses, activity, context), [subagents](subagents.md)
(chips), [desktop-shell](desktop-shell.md) (stores, keymap, mock bridge). Opened over by
[screen-spawn](screen-spawn.md).

**Only work that lands in a repository.** An artifact agent (the conversation in an artifact's Agent panel,
"Edit <artifact>" or a board's "Plan: …"; `AgentSummary.artifactId` set) is not on the Wall: no tile, not in the
filter counts or Needs you, the Projects sidebar, J / K / N, Focus's agent list or the Archived view (`onWall` in
`stores/agents.ts`; main's `agents.listArchived` leaves them out). Its home is the artifact's Agent panel, and its
needs-you prompts reach the person through the rail's Artifacts item, a desktop notification and a toast with Open
([screen-artifacts](screen-artifacts.md), [ADR 0017](../../adr/0017-artifact-agents.md), amendment
2026-12-07). Agents an artifact agent *starts* (`agents_start` from a board, Autopilot, fixers) work in worktrees and
are on the Wall like any agent.

**The exception: video export sessions** ([video-export](video-export.md), [ADR 0052](../../adr/0052-export-a-design-as-a-video-made-by.md)).
An agent with `purpose: 'video-export'` carries its design's `artifactId` but is a Wall session: `onWall` is
`!isArtifactConversation(a)`, so it has a tile, counts under All, Needs you (while it asks) and the other filters,
is in the Projects sidebar, J / K / N and Focus's agent list, and its toasts and desktop notifications open Focus,
not the design (`conversationArtifact` in `stores/agents.ts`, `showAgentFromNotification`). Its tile's place label
is **video** (`branchLabel`). It never shows Review diff, Open PR, Push or Commit (`ReviewActions.tsx` skips it;
Review and Source Control leave out every agent with an `artifactId`). It stays on the Wall after every turn and
across restarts until the user archives it; **Archive** asks first ("Archive *title*?", "Your takes stay in
*folder*.", `useArchiveAgent` in `VideoTakes.tsx`, also Focus's Archive). The Archived view lists it (main's
`agents.listArchived` keeps `spec.purpose = 'video-export'` rows with `artifactAgents: false` and leaves them out of
the design's History), and Unarchive resumes it like any agent, so `video_export_finish` works again.

## Views

The switch next to the title reads **Line · Tiles · Archived (N)** (`WallView` in `wallState.ts`: `line`, `active` for
Tiles, `archived`). It opens on the Line, or on Tiles when that was picked last: `pickView` (`startView.ts`) keeps a pick
of Line or Tiles in `settings.ui.agentsView` (`line` by default), and `connectStartView` applies it once, when a window has
read the settings. Archived is never kept, and a pick in one window does not move another. "Show agents as tiles" / "Show
agents on the line" in the command bar (`oide.wall.switchView`) switches between the two. "Go to Agents", "Search agents",
a spawn, a click on an agent in the Projects sidebar and the orchestrator's `ui_open` leave Archived for the live view the person
last used (`showLive`), and never
switch between Line and Tiles. A pick reports `wall_view_changed`. The Projects sidebar is beside
all three views and stays in place when the view changes. The rest of this page describes Tiles, except [The line](#the-line) and
[Archived agents](#archived-agents).

## Layout

| Part | What it shows | Source |
| --- | --- | --- |
| Projects sidebar (248px) | "All projects" + each project with its agent count and, when its main checkout is behind its upstream after the background fetch, an amber **Pull N** button (`git.pull` with `from: 'sidebar'`, fast-forward only; a toast says what was pulled or why git refused; when the checkout also has unpushed commits it opens the rebase-or-merge dialog instead, see [screen-source-control](screen-source-control.md); sync state from `useSyncStates`, one `git.sync` per project, refreshed on `git.changed`), and an icon while an extension works on it, needs the person or failed there (`ProjectStatusIcon`, [extensions](extensions.md#status-ctx-status)); agent rows with status dot (click selects the tile, or the row on the Line, and first shows what a search, a chip or the scope hides; on the Line a reviewer, which has no row, selects its builder's; in Archived the click first goes to the live view used last (`showLive`), selects the agent there, and resets the search, the chip or the scope only where that one hides it); New project (+, opens the [New project](new-project.md) dialog); Legend (Tiles and Archived: running, waiting on you, ready for review, subagent; the Line: [its marks](#the-line-view)). **Right click on a project** (or the Menu key / Shift+F10 on it) opens its context menu (`ProjectMenu.tsx`, `ContextMenu` from `@oide/ui`): New agent… (Spawn on the project); Fetch, Pull (count behind), Commit… (the Source control Commit dialog with the main checkout's uncommitted files; off when there are none), Push (count ahead), Open in Source control; Open terminal (a shell in the project folder, Files terminal panel), Reveal in File Explorer / Finder, Copy path; **Remove from oIDE…** (`projects.remove`: the folder stays; asks first only when the project has agents, which go with it, their worktree folders kept) and **Remove & delete folder…** (`projects.delete`: the user types the project name, main checks it again, removes the project with its agents *and their worktrees*, then moves the folder to the Recycle Bin / Trash; never a filesystem root or the home folder; the dialog lists uncommitted files and unpushed commits; if only the trash step fails, a warning says so and the project stays removed) | `useProjects`, `useAgents`; "All projects" and project headers set the shared scope (`useScope.setScope`), so they double as the project scope switcher for Files and Source control |
| Header row | "All agents" or the project name; filter chips All / Needs you / Running / Review with counts; **Search agents** (Line and Tiles, with agents only: title, branch, project name and latest activity line, case-insensitive, every word must match in any order, `-` and `_` read as spaces (`lib/search.ts`, shared with Settings, board cards and the Marketplace); combines with the chips and scope, the chip counts ignore it; query in `wallState.ts`, cleared by Spawn; `matchesQuery` in `logic.ts`; no match → "No agents match …" with Clear search; `wall_search_used` 1.5 s after typing stops, once per distinct query per visit); Spawn agent | counts from `filterCounts()` over agents in scope |
| Tile grid | `repeat(auto-fill, minmax(300px, 1fr))`, gap 12; one column [on a phone](#on-a-phone) | one `AgentTile` per visible id |
| Artifacts aside (280px, hidden under 1280px) | three newest artifacts in scope with 72px thumbnails (design snapshots, doc excerpts) (the shared `ArtifactThumbnail` from the Artifacts screen; the stylised kind blocks until it loads or when there is nothing to show), "used by N agents" / "being written now"; the promo card (`PromoCard.tsx`): oIDE's own promos, not ads, rotating in queue order every 30 minutes on wall-clock slots (every window and restart agree), with dots to switch by hand until the next slot. Queue: Marketplace (Browse extensions), Find us on Product Hunt (the website's "Find us on" badge drawn inline, no request to Product Hunt; opens `producthunt.com/products/oide` in the browser), Join our Discord (Discord's logo drawn inline; opens oIDE's invite `discord.gg/CNJC7vt9K5` in the browser). Add a promo by adding to `PROMOS` and to the `wall_promo_clicked` enum in [telemetry](telemetry.md) | `artifacts.list`, `artifacts.uses` (reloads on `artifacts.changed`) |
| Compact confirm | "Compact this session?" with the 44px ring | opened by a tile's context ring |

## On a phone

Under 700px wide ([phone](phone.md)); with a mouse at 1280px nothing differs. Every view has the whole width: main has no minimum
there (`MAIN_MIN_CLASS`, and `phone:min-w-0` on the Line's box).

- **The Projects sidebar is a sheet** (`ResizableAside`'s `sheet`). The button in the bar that names the chosen project (`ProjectsButton`
  in `index.tsx`, "Projects: *name*" to a screen reader) opens it; it stands in for the title, which stays for screen readers, and for
  the Line's project picker. Choosing a project or an agent closes the sheet, and the agent's tile or row has the focus. A tap on the
  chosen project keeps it, where a click beside main goes back to All projects. Opening Spawn closes the sheet too: Agents stays mounted
  under Spawn, and the new tile would come back under it. With no project open there is no button: the empty state opens one.
- **In the sheet** New project is a button with its name. By touch each project has a visible **···** with the entries of the
  right-click menu (`openFrom`), also on a tablet; it, Pull, the projects and the agents are 44px high. The dialogs of that menu are
  drawn beside the sidebar, not in it: Back closes the sheet, and all that is in it is hidden then.
- **The bar** wraps: project and views, then in Tiles the chips, then the search and Spawn. In Archived the search has the last line with
  Spawn.
- **Tiles** are one column. In a question's footer the reply has a line of its own, its buttons the next. On a request Deny stands beside Allow once and
  "Always in *project*" under them; a long name is cut, never the button. By touch the buttons of the focused tile name no key, and the tip about the keyboard does not show.
- **Checks nobody accepted** (`ChecksListHeld.tsx`), in the Line and in Tiles, are two lines and a button: the project, how many agents
  it holds, and **Accept**, so the river and the first answer card stay on the first screen. The button opens the question that lists
  every command. That question cuts a command over 300 characters (`PROJECT_CHECK_LIMITS.maxCommandAsked`), so with one the button is
  **Read commands** and opens the list in full, with its own Accept. The held agents are not named: their rows and tiles say it.
- **Archived**: a row is 118px high instead of 64px (`PHONE_ROW_HEIGHT` in `ArchivedList.tsx`; the list measures anew when the phone is turned).
  The title has a line, then outcome, project · branch and date, then Open, Unarchive and ··· (the row's menu, with Delete permanently…)
  and, in the room left beside them, the lines added and removed over the files and the cost: numbers too long for that room take a second line
  there, never a line of the row. The merge commit and "worktree deleted" are not on it.

`e2e/phone-agents.spec.ts` covers all of it by tapping at 390 × 844 and 360 × 800. The Line's own columns, chips and cards: [the Line on a phone](#the-line-on-a-phone).

## Tile

The time after `Running` is how long this run has lasted (`statusDetail`), not the agent's age: it counts from
`AgentSummary.runningSince`, which the reducer sets each time the status becomes `running` from any other and removes when it
stops being `running`. So a message, a resume and an answered permission request (allowed or denied) each start the time
again: until the answer the agent stood still. Without the field (a summary stored before it) the tile says `Running` with
no time. `Starting` has none.

Header: `project · branch` (mono; `project folder` when it has no branch), status label + dot (`Running · 14m`, `Needs permission`, `Has a question`, `Turn ended`, `Waiting on a job`,
`Ready for review`, `Paused by plan limit`, `Error`, `Queued`, …), context ring button. Title on its own full-width row; below it, a wrapping badge row (only when there is a
badge): an "Antigravity" badge for agents on Antigravity's `agy` ([antigravity](antigravity.md)), a mode badge when the
agent's mode differs from its CLI's Settings default mode (Bypass always, as a red warning badge), and the merge-conflict badge. Badges never share the title's row, so they can't squeeze it. Pressing a button of an unfocused tile does not focus the tile (its Y / D key hints would shift the prompt buttons under the pointer), and a click that began on a control never opens Focus.
Tone (card colours) from `agentStatusMeta(status).tone`. `Turn ended` ([ADR 0064](../../adr/0064-a-turn-that-asked-nothing-ends-as-turn.md): the turn submitted nothing and asked nothing) is neutral: a grey dot, no amber card, and it is in no filter chip but All. `Waiting on a job` (the same, while a command the agent started runs in the background) is neutral too, with the running green dot, and also only under All: it needs nobody and holds no slot.

**Right-click a tile** (or press the Menu key / Shift+F10 on the focused tile) for the agent's actions: a menu
labelled "Actions for *title*", built by `agentMenuItems(agent, { surface: 'wall_tile' })` in
`lib/agentMenu.ts`, the one list of agent actions every agent list uses (the sidebar rows, the Focus agent list and the
Archived list below). Every item calls the action the Focus header calls, so a pick does what the header button does:
Open in Focus; Review (ready for review); Rename… (opens Focus with the title as an input, through
`useRenameRequest`, which the header takes once as it mounts); Resume (paused, stopped, error, rate-limited;
disabled with the reason when `resumeBlocked`) or Pause (running, starting, needs permission; disabled while
queued); Stop; Compact… (asks first, like the context ring); Open pull request (ready for review with no PR, as
the footer's Open PR, hidden while `git.prAvailable` says no: `stores/prAvailability.ts` keeps a yes for the session and asks
again after a no when a tile mounts, on `git.changed`, on window focus and when the Clone tab found gh signed in); Run again (error, stopped); then Copy transcript as
Markdown, Copy branch name, Copy worktree path, Reveal worktree folder, Open worktree in Files; then Archive
(`canArchive`, with the Undo toast; a video export session asks first through `useArchiveAgent`). The status sets
(`RESUMABLE`, `PAUSABLE`, `STOPPABLE`, `RERUNNABLE`) live next to the builder and the Focus header imports them.
An archived agent's menu is Open, Unarchive, Run again, Rename…, the copy and worktree items, then Delete
permanently… (main asks natively). A right-click on a control inside the tile (button, link, input) keeps the
default behaviour; the tile keeps a soft accent ring while its menu is open. The menu and the archive dialog render
outside the tile, so nothing in them reaches the tile's click and key handlers. Opening it reports
`context_menu_opened` with surface `wall_tile`.

**Right-click a sidebar agent row** (or the Menu key / Shift+F10 on it) for the same menu (surface
`wall_sidebar_agent`): the row turns `bg-selected` while it is open, Compact… asks first through the Wall's dialog
like the tile's, and Archive asks first for a video export session (`useArchiveAgent`). The row subscribes to its
title, status, purpose and video takes only; the menu reads the whole agent when it opens.

The body, 92px high (a permission request can make it taller), depends on `tileBodyKind(agent)`:

| Kind | Body | Footer |
| --- | --- | --- |
| activity (running, starting, paused, stopped) | last 5 `activity` lines: `●` done, `◐` in progress (ends with "…", or a running subagent's line), `⎿` results, `↳ Subagent` lines, `+n −n` coloured | diff stat (`DiffStat`) or "No changes yet"; Resume for paused/stopped; Open |
| permission | "Subagent *X* wants to run:" + the command (Bash, PowerShell), path (Edit/Write), URL (WebFetch), server and command ([`vault_ssh`](vault-ssh.md#for-a-planning-agent-vault_ssh)) or the tool's whole input, on up to four lines, + the tool's description | [Show all](#nothing-is-allowed-unseen) in place of Allow once and Always while the text is cut off. Allow once · Always in *project* (tooltip shows the rule saved; greyed out when the request has no `suggestedRule`) · Deny · Open. Y / D hints show when the tile is focused. An agent start (`mcp__oide__agents_start`, ADR 0027) shows its title and "Open the agent to read the whole goal": no Allow or Always on the tile (and Y does nothing), only Deny and Open; it is allowed in Focus or the artifact's Agent panel, which show the whole goal (`allowedFromTile` in `logic.ts`). A plan (`ExitPlanMode`) works the same way: "has a plan ready:" + the plan's first line, approved in Focus or the Agent panel where the whole plan shows; the tile offers only **Keep planning** and Open. An `AskUserQuestion` reads "has a question:" + the first question and "Open the agent to answer": only Skip and Open, since an Allow would send no answers |
| vault (a [Vault request](screen-focus.md#the-vault-request) is open: its call waits, or the turn ended without an answer) | "Wants to use *entry*" and the command, request or host on two lines; while the Vault is locked only that it wants something | **Answer** and Open, both open Focus. It cannot be answered here, by Y or D, or by Allow all: all of it has to be readable first |
| question (has a question, turn ended) | `lastMessage`, as here and in the next two rows without its Markdown (`lib/markdownPreview.ts`: `**checkout**` reads checkout) | inline reply box (amber for a question, neutral for a turn that ended) → `agents.send` text; paste a screenshot, drop files, the paperclip (Attach file) or the pencil ([Sketch](screen-artifacts.md#sketch)) to add attachments, shown as one compact chip row above the input (see [screen-focus](screen-focus.md#attachments)) |
| job (waiting on a job) | `lastMessage` (two lines), then what it waits on: "Publish the emulator image · running 4m 10s" (its oldest running `backgroundCommands` entry, ticking each second), "· and 1 more" when several run; a click opens that command in Focus (`focus { agentId, commandId }`). None listed (the tracker did not recognise the tool that started it): "Waiting on a background job · 1m 5s", since `jobWaitSince` | the neutral inline reply box · Open |
| review | `review.summary`, the checks oIDE ran (in a [landing batch](verification.md#landing-batches) "Landing: being checked with main and 2 others" instead; in a [gate batch](verification.md#gate-batches) the checks step reads "Checks: together with 3 others", "Checks: waiting up to 2 min for more submissions" or "Checks: finding which change failed") + diff stat | Review diff (→ Review) · Open PR (`git.openPr` then `shell.openExternal`; hidden when `git.prAvailable` says no) · with an open/draft PR: View PR #n + Push (`git.pushToPr`: follow-up commits and leftover files go to that PR; shown only when the worktree has some; see [Review](screen-review.md)). The buttons live in `components/ReviewActions.tsx`, shared with the suggestions above the Focus composer ([screen-focus](screen-focus.md)) |
| artifact-review | Never on a tile: an artifact agent is not on the Wall. Focus's suggested actions still use the kind (Open artifact, Commit) | none |
| video | A video export session between turns (has a question, turn ended, ready for review, stopped, paused or done) with at least one take or a `lastFailure` (`VideoTakes.tsx`, also above the Focus composer): the design's title (Open artifact), length · aspect · voice ("30 s · 16:9 · Heart voice"), the latest take "Take 3 · 2 min ago · *note*" with **Play** (the take large in a dialog, `TakeDialog` from Focus's `TakePlayer.tsx`, streamed on `oide-video:`; [video export](video-export.md#playing-a-take-in-the-app-oide-video)) and **Show in folder** (`artifacts.revealExport` with that take's folder), a disclosure "N earlier takes" listing each with Play and Show in folder (a click on it opens it and never opens Focus: `summary` is one of the tile's controls in `AgentTile.tsx`), and the last failure's reason in red when the last attempt failed (a failure after the newest take). Without a take yet, its turn ends in the question body instead | the reply box (placeholder "Ask for changes to the video…"; a reply is a follow-up turn that makes the next take) · Archive (asks first) · Resume when paused · Open |
| queued | "Waiting for a free slot", max running from Settings ("Settings › Agents" in it is a link to that row, as [on the Line](#the-line); "on this computer, across every account" once there is a second account: one limit for the whole computer, ADR 0024 amendment 2026-12-10); it starts when any other agent finishes | Open |
| rate-limited | reset time; "oIDE does not retry on its own" | "Resets 4:00 PM" · Resume (manual only) · Open |
| error | "The claude process exited with code N" + last error line | Resume (`agents.resume`, respawns with `--resume`) · Open |

### Nothing is allowed unseen

A request can be allowed from a tile or a row only after all of its text was on screen. Deny (and D) never waits for that.

- **Tile** (`PermissionBody` in `TileBody.tsx`): the text wraps over at most four lines, line breaks included. `useCutOff`
  (`line/AnswerStrip.tsx`) measures it, again when the tile's size changes. While part of it is cut off, the footer has
  **Show all** instead of Allow once and Always in *project*. Show all, or Y, opens the whole text in a box that scrolls
  and takes the focus (`WholeText` in `components/WholeRequest.tsx`: a labelled region, so the arrow keys scroll it and a
  screen reader reads it); then both are offered. A click within 500 ms after Show all does nothing, so a double click
  never allows.
- **Line**: Y allows at once only while the row's tooltip is open and shows everything (`tipShowsAll` in `LineRow.tsx`, read
  at the key press). Otherwise (cut off at four lines, or closed by a scroll) it opens `WholeRequestDialog`: the whole text
  in the same scrolling box, with Allow once (Y) and Deny (D). Esc closes it without an answer.
- What was seen is kept by request id (`seen` and `reading` in `wallState.ts`), so a new request starts unseen, and the
  dialog closes when its request is gone. Holding Y down counts as one press.
- A tool without words of its own (an MCP tool) shows its whole input, as the Line's answer cards do; its summary is cut short.

Narrow tiles wrap their footer by group, not button by button (`TileBody.tsx`, `FOOTER` / `TRAILING`):
the buttons stay on the first row, and the trailing group moves to its own row with its last control
on the right. On review tiles that row holds the PR state badge and CI (`PrStatus`, split from the
`PrButton`) on the left and Archive on the right. On the other tiles it holds Archive · Resume · Open,
right-aligned, after View PR and the PR status when the agent has a PR (a queued or running agent
whose earlier work was opened as a PR). `PrButton` and `PrStatus` are separate items there, never one
`PrLink`, so the group wraps inside the tile instead of running past its edge. When the tile is wide
enough, everything fits on one row.

Subagent chips: `ModelLetterChip` per subagent (dot = status, letter = model family H/S/O/F), summary
from `subagentSummary()` ("2 of 3 running", "1 needs you", "1 running, 1 queued", "3 done"), tooltip from
`subagentDetail()` ("Sonnet, medium effort · routed as standard · needs permission · asking to run …").
Clicking a chip opens Focus on that subagent. "No subagents" when there are none.
**Right-click a chip** (or the Menu key / Shift+F10 on it) for the subagent's menu (`subagentMenuItems` in
`lib/subagentMenu.ts`, shared with the Focus agent list): **Open subagent**; **Stop subagent**, only while it is
active (`isSubagentActive`: running, needs permission or queued), the same `agents.stopSubagent` call and toast as
the Focus header's button (`stopSubagent` in `screens/Focus/actions.ts`; its title says it takes effect at the
subagent's next tool call; once sent, the tile remembers it and the item reads "Stopping at next tool call…", disabled, as in Focus; a failed stop offers it again); and **Copy name**. The chip's menu stops the right-click there, so the tile's agent menu
does not open too; one `useContextMenu` per tile (target = the subagent id) renders it outside the card, like
the agent menu, so a pick never reaches the tile's click handler. Reported as `context_menu_opened` surface `subagent`.
The chip list is capped at about three and a half rows (95px) and scrolls past that, so an agent that ran
dozens of subagents does not stretch its tile and, through the grid row, every tile beside it. Clicks on
that scrollbar do not open the agent. Chip tooltips use `Tooltip`'s `portal` mode (a fixed bubble in
`document.body`, hidden on any scroll) so the scroll box cannot clip them.

Context ring: `contextUsed / contextWindow`, amber from Settings `contextWarnAt`, red and tooltip
"/compact suggested" from `contextSuggestCompactAt`. Clicking opens the confirm; only Compact calls
`agents.compact` and then toasts "Sent /compact to … Compacting…". oIDE never compacts without it.

Badge tooltips: the Autopilot line's badges (the verification gate badge, the reviewer badge, the
verdict, "Needs a person" and "Started by Autopilot") use the kit's `Tooltip` (portal mode), not a
native `title`. Each is a tab stop, so the tooltip opens on keyboard focus as on hover, and it is the
badge's accessible description (`aria-describedby`). The first line carries the specifics (round and
reason, file count, reviewer and builder, verdict summary, card title), the next the fixed sentence.
The words live in one place, `lib/badgeTips.ts` (rendered by `components/TipLines.tsx`); the matching
one-time tips (`wall.verifying`, `wall.gate-fixing`, `wall.verified`, `wall.gate-failed`,
`wall.needs-person`) use the same sentences. `badgeTips.test.ts` fails when a gate state, approval
state or Autopilot hold reason has no wording. The other badges (mode, Antigravity, merge conflicts,
PR fix) still use `title`.

Merge conflicts ([screen-review](screen-review.md#merge-conflicts)): a tile whose agent is resolving conflicts oIDE sent it
(`summary.mergeConflict`) carries a "Resolving merge conflicts" badge in the badge row under the title, after the mode badge; one fixing its PR on its own (`summary.prFix`, see PR auto-fix below) carries "Fixing CI" or "Fixing PR conflicts"; a Ready-for-review one whose diff touches [paths that always need a person](human-paths.md) (`needsPerson(summary)`) carries an amber "Needs a person" badge (tooltip: how many files and which paths), never anything green (a failed gate does not hide it: "Gate failed" and "Needs a person" show side by side, also once a fix turn ended without a submit), and counts under Needs you (`isNeedsYou` in `stores/agents.ts`; main's app icon badge counts it too), but only once the verification gate is done with it: while the gate is checking or reviewing, the tile says Verifying with no Needs a person badge and counts under Running, since nothing waits on the person yet (`needsAPerson`). A Ready-for-review tile
shows, next to its diff stat, how its branch stands against the main checkout ("Up to date with main",
"Behind main by 2 · would conflict"), from the cached `git.predictMerge` answer (`stores/mergePrediction.ts`).
An agent whose turn ended on an action Auto mode blocked (`summary.autoBlocked`, `waitsAfterAutoBlock`) counts under
Needs you (filter and count, `isNeedsYou`), never under Review, until the person writes or changes the mode, which
clears it; main tells it with a warning toast and a desktop notification ([desktop-shell](desktop-shell.md)).

Each tile has a visually hidden `aria-live="polite"` region with "<title>: <status>", so status
changes are announced.

## Keys (keymap scope `wall`)

| Key | Action |
| --- | --- |
| J / K | Focus the next / previous visible tile (wraps). DOM focus moves to the tile (`tabIndex=0`, accent ring) |
| N | Focus the next tile that needs you (`nextNeedsYou`, wraps); widens the filter to All if it hides them; toast when none |
| / | Focus Search agents (`wall.search`, rebindable). In the input: Esc clears and leaves, Enter or ↓ focuses the first match. J / K / N move only among matching tiles. Command bar: "Search agents" |
| Enter | On a focused tile: open Focus |
| Y / D | Allow once / Deny the focused tile's pending permission (falls through when it has none). While its text is cut off, the first Y [shows all of it](#nothing-is-allowed-unseen) |
| Esc | Clear the selection |

The Wall pushes its scope one render after mount so it sits above App's global N (which opens Focus).
The compact confirm pushes a modal scope so J/K/N/Y/D do nothing while it is open.

## The line

The five steps work goes through, and each agent's small status mark: one pure module, `lib/line.ts`
(`apps/desktop/src/renderer/src/lib/line.ts`), so the line, the river, the answer cards and Focus always agree. The Line
view draws it; the tiles above do not use it.

| Agent | Step | Mark | Text |
|---|---|---|---|
| `queued` | Queued | queued | Queued |
| `starting`, `running`, `waiting-on-job` | Working | running | Starting, Running, Waiting on a job |
| `rate-limited` | Working | limit | Waits for the plan limit |
| `needs-permission` | Working | permission | Needs permission |
| `needs-permission` whose request is an `AskUserQuestion` (`asksQuestion` in `Wall/logic.ts`; the tile says the same) | Working | question | Has a question |
| waits for the [Vault](vault.md): `needs-permission` with `vaultWait`, or its turn is over and one unlock or answer sets it going (`waitsOnVault`); also `queued` while [the key of its model](vault.md#where-a-models-key-is-securitymodel-keysts) or [the token of an MCP server](vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts) is in the locked Vault (its tile then has **Unlock**) | Working | vault | Waits for the vault |
| `has-question` | Working | question | Has a question |
| `turn-ended` | Working | ended | Turn ended, the tile's words: it asked nothing, so it has no question mark and no answer card |
| `turn-ended` or `waiting-on-job` after Auto mode blocked an action | Working | question | Auto mode blocked an action |
| `error`, `stopped`, `paused` | Working | stopped | Error, Stopped (or Interrupted), Paused; Over its budget |
| at work (`starting`, `running`, `waiting-on-job`) while the gate is `fixing` | Working | failing | Fixing checks, Fixing review findings, Resolving conflicts with main |
| submitted, gate `fixing` | Working | failing | as above |
| submitted, gate `failed` | Working | failed | Gate failed, Line problem |
| submitted, gate `checking` | Checking | checks | Checking, Checks retry later |
| submitted, gate `base-failing` | Checking | checks | Main fails this check too |
| submitted, gate `checks-missing` | Checking | unchecked | Checks did not run: merge main (or what else gets them to run) |
| submitted, its check run waits for the checks list to be accepted | Checking | unchecked | Checks list changed: accept it |
| submitted, gate `reviewing` | Checking | review | In review |
| submitted, gate `verified`, nothing in its way | Finished | ready | Verified |
| finished, CI fails on its open pull request | Finished | ci | CI fails; CI did not run (no runner) |
| finished, `mergeConflict`, `baseConflict`, or its open pull request conflicts | Finished | conflicts | Resolving merge conflicts; Conflicts with main |
| finished, `prFix` and no conflict of the branch itself | Finished | fixing | Fixing CI, Fixing PR conflicts |
| submitted, gate `needs-person`, or paths that need a person | Finished | person | Needs a person |
| submitted, no gate result, but it has a check run or a review the person asked for | Finished | person | Ready for review |
| submitted, no gate result | Finished | unverified | Ready for review, not checked |
| archived, reason `merged` | Landed | landed | Merged |
| a reviewer, an agent `onWall` leaves out, archived for another reason | none | | |

- "Submitted" is `ready-for-review` or `done`. Only then does the gate decide; any other status wins over a gate
  result. The text never says that checks passed when they did not run.
- `failed` and `unchecked` are work the gate handed to the person (`isGateFailed`, or a checks list to accept): oIDE has stopped,
  so they never share a mark or a chip with work it is still on (`failing`, `checks`). `why` is the gate's own reason.
- **Waits for the vault** wins over an ended turn, a question and submitted work: the agent said what it is missing. `waitsOnVault` and `restsOnVault`
  (`packages/protocol/src/agent.ts`) are the one rule for the mark, the cards, the status bar, the dialog and the Vault screen, so all say the same number. An agent at work keeps
  its own mark while a request of an earlier call is open. An agent an unlock may not wake (`vaultWait.notWoken`: stopped, at its plan limit, over budget) does not count.
- **Finished** is work that is not merged yet; only `ready` is Verified with nothing in its way. What blocks the merge wins over what the
  gate said, in the words of the tile's badges, and the text names all of it ("Conflicts with main, CI fails", "CI fails, needs a person").
  CI fails from the first failed check on (`ciFails`), as on the tile. A closed or merged pull request blocks nothing.
- `lineMarkOf(agent)` gives step, mark and text; `lineStepOf(agent)` the step. A reviewer has no step because the
  builder it reviews stands for it. Project-folder agents have one, which Autopilot's `lineNodeOf` does not give them.
- `lineParts(step)`: the status chips. Working: running, failing checks, failed (need you), wait for the vault, need permission, questions, stopped, plan limit,
  turn ended.
  Checking: not checked (need you), in checks, in review. Finished: CI fails, have conflicts, being fixed, need your review, not checked;
  `ready` has none.
- `sortStep(step, agents)`: Working goes vault, permission, question, stopped, limit, failed, failing, ended, running, oldest first in each; Checking
  puts unchecked first, the rest oldest first; the
  other steps go oldest first, Landed newest first.
- `lineOrder(agents)`: what J and K walk on the line, the columns left to right and each from top to bottom, without
  Landed.
- `lineGroups(agents)`: the groups of [Focus's agent list](screen-focus.md#the-agent-list), and what J and K walk there:
  Needs you (`isNeedsYou`, by mark in Working's order, then submitted work), Finished, Working, Checking, Queued.
- `placeOf(agent)`: mark and text of any agent, also one that is not on the line (Focus lists the open agent whatever it is).
- `MARK_PHRASE`: one short phrase per mark, beside `LINE_MARKS`. The [legend](#the-line-view) shows it, and it is an agent's text (tooltip,
  accessible name) where nothing more exact is known, such as "Needs a person", "Waits for the plan limit" and "Merged".
- A new `AgentStatus` or gate state does not compile, and fails `lib/line.test.ts`, until it has a mark; nor does a mark without a phrase.

### The Line view

`screens/Wall/line/` ([ADR 0067](../../adr/0067-the-line-is-a-view-of-the-agents.md)). About thirty agents fit without
scrolling. The page does not scroll; each column scrolls inside itself. In a narrow or zoomed window it is the other way
round, see [below](#the-line-in-narrow-and-zoomed-windows).

- **Bar** (`Wall/index.tsx`, shared with the other views): "The line", the view switch, a project picker (all or one, the
  shared scope the sidebar sets, so the two always agree), Search agents, Spawn agent. The Projects sidebar is on the left as
  on Tiles. No Artifacts aside or filter chips; the chip picked in Tiles does not apply.
- **Above the columns**: the load error, `LineAlarmBanners`, `ChecksListHeldBanners` and "No agents match …". When they
  need more than half the height they scroll in their own box. "No agents yet" and "Start a project" replace the columns.
- **Columns** (`LineColumn.tsx`): Queued, Working, Checking, Finished ("Not merged yet"), Landed today, as wide as 1, 3, 1, 1, 1. Each
  has its heading, a line of help and its rows (after scope and search); [the river](#the-river) above has the counts. Working flows in three
  text columns. Landed today (`LandedColumn.tsx`) has grey rows, newest first, that open the archived session in Focus;
  it is only its heading until that is read. When everything has landed the columns stay, instead of "No agents yet".
- **What queued agents wait for** (`components/RunningLimit.tsx`): while Queued has rows its help is "4 of 4 agents running. The next one
  starts when one finishes." and **Change the limit**, which opens Settings › Agents at "Max agents running at once" (anchor `max-running`) and sends
  `wall_limit_opened` ([telemetry](telemetry.md#workspace-eventsworkspacets)). It counts as the limit does, with `holdsRunningSlot` (`packages/protocol/src/agent.ts`; the
  supervisor's `runningCount` uses the same statuses and `takesRunningSlot`): agents starting, running or waiting for a permission, in every project
  and account whatever the scope, without artifact agents and the orchestrator. Over the limit (it was lowered): "The next one starts when 2 finish."; under it: "The next one starts soon." Without rows it is "Waits for a free slot".
- **Rows** (`components/LineRow.tsx`, shared with Focus's agent list): a 26px `<button>` with the 16px `StatusMark` and the title, named "*title*: *status*" (a plan limit with its reset time). Click
  or Enter opens Focus. A right-click, the Menu key or Shift+F10 opens the tile's menu (surface `wall_line`). A row keeps
  the focus when its agent moves to another column.
- **Work the gate handed to you** (failed, unchecked) has the gate's reason in the row's name and tooltip, and the tooltip says
  "Next step: Review".
- **Tooltip**, on hover and keyboard focus: the title, the status with its time, what the agent asks or its latest
  activity line, and "Click to open in Focus". On the Line, finished work on the review card also says why it cannot merge there
  ("Cannot merge from the Line: would cause merge conflicts", [the reasons](#merging-from-the-line)); Focus's list, which has the same row, does not. A time shows only where the summary records when the status began:
  `pendingPermission.createdAt`, `runningSince` (the [tile](#tile)'s time, also while it fixes what the gate sent back), `jobWaitSince`, the gate's start (checking) or end (failed, unchecked, ready), `review.submittedAt`
  without a gate, the budget hit, the interruption; a plan limit shows when it resets, or did ("resets 4:00 PM", then "reset 4:00 PM"; `limitReset`), and nothing when the
  CLI gave no time.
- **Marks** (`components/StatusMark.tsx`): 16px with an icon for vault (a key on filled amber), permission, question, stopped, plan limit (an amber ring with a pause sign: it stands still until the person resumes it), failed and unchecked (a filled amber circle with "!"), failing (a red ring with
  a turning arrow: the agent is on it), CI fails (a red ring with "!"), conflicts (an amber ring with a branch), fixing (an amber ring with a turning arrow),
  person (a blue ring with an eye), unverified (an empty blue ring) and ready (a filled blue circle with a check); a 10px dot for
  queued (dashed), turn ended (filled light grey, as on its tile), running (filled green), checks (an empty green ring), review (a half-filled green ring: the shape differs, not the colour) and landed (grey).
- **Legend**, at the bottom of the Projects sidebar (`LineLegend` in `ProjectSidebar.tsx`): the marks that at least one row has now, after scope and search
  and with what landed, drawn with `StatusMark` and named by `MARK_PHRASE`. `useMarksShown` (`line/useMarks.ts`) says which; the river counts with the
  same file. Without rows there is no legend.
- **Keys**: the ones in the table above. Esc first unpins a status chip, then clears the selection. J and K walk `lineOrder`; N takes the next agent that needs you in that order.
  Y and D answer only the focused row's own request (Y first [shows all of it](#nothing-is-allowed-unseen) when the tooltip does not), follow `allowedFromTile`, and do nothing while a search or the scope
  hides that row. New agents light up and take the focus, as on tiles.
- Rows carry the tile's DOM id (`tileDomId`), so N and the banners' agent buttons work in both views. Landed rows do not:
  J, K and N pass them by, and one that takes the focus clears the selection, so Y and D answer nothing there.

### The river

`line/River.tsx`, 112px high above the columns: the picture of the line. It follows the scope and the search, as the
columns do, and subscribes to the counts only.

- **Body** (`line/riverPath.ts`, pure: counts to SVG path data): as thick in each step as the work there, 3 to 100 units
  of the 1000 × 112 box, at its thickest from 36 agents on. Green (Working, Checking) to blue (Ready) to grey (Landed),
  from the `river-*` tokens ([design-system › Colour](design-system.md#colour)).
- **Layers inside Working**, rising from the lower edge, each on top of the one before: everything stuck (failing, waiting
  for the person, stopped), then waiting for the person (failed work too), plan limits and stopped (hatched amber), then stopped (red). A layer's height
  is its share of the body. A turn that ended is in none of them: it is neither stuck nor waiting.
- **Counts**: one per step on the river, the only place they show. The picture has `role="img"` and reads them all: "Agents
  in each step: Queued 4, Working 20, …". Landed has no number, there or in the name, until what landed is read.
- **Status chips** from `lineParts`, under the counts of Working, Checking and Finished; a status without agents has none. When the
  column gets narrow, Working's labels first shorten ("failing", "permission") and then leave the mark and the number;
  Checking's shorten ("need you", "checks", "review"). With a not checked chip Checking's number moves up as Working's
  and its chips wrap below it. Finished's always do; of more than two only mark and number show. The chips of a plan limit, of turns that ended and of failed work are a sixth to an eighth in Working, so while
  they are there the others give way at larger widths (`ROOM` in `River.tsx`). The Vault's chip ("for the vault" when short) does the same, except with at most two others beside it: those three keep their words down to 362px, so a window of 1280px
  shows them. The full words stay in the name and the `title`.
- **Light**: hovering or focusing a chip lights up its rows and dims all others to 28%, landed ones too. Dimmed rows still
  take clicks and focus; the one with keyboard focus shows at full strength. A click pins the chip (`aria-pressed`), a
  second click or Esc unpins it, and the pin goes away with its last agent, or when a search or scope hides them all. It
  survives a visit to Focus. A pin sends `wall_line_chip_pinned` ([telemetry](telemetry.md#workspace-eventsworkspacets)).
- The lit group is in `wallState.ts`: `pointed` (a mark, or a list of agent ids for the answer cards) wins over `pinned` (a
  mark), and `rowLight()` says for a row whether it is lit, dimmed or neither. No list is copied, so an agent that changes
  status lights up or dims at once.
- Shapes ease over 300 ms: every path keeps the same commands, so CSS can move `d`. With `prefers-reduced-motion` nothing
  moves.

### What clears the most

`line/AnswerStrip.tsx`, along the lower edge: what waits for an answer, one card per answer. `line/asks.ts` (pure) makes
the groups from the agents the columns show (scope and search), the largest first; of one size merges,
then requests, questions, errors, plan limits that have reset, and finished work for Review. Plan limits that have not reset come
last whatever their size: their card clears nothing, so it never takes the place of one that does.

The strip shows five cards (`MAX_CARDS`). When there are more it ends with **"and 2 more"**, a button that shows them all and then reads "Show
fewer". It sits beside the row of cards, not in it, so a row that scrolls sideways never hides it. The second click of a double click does nothing.

| Card | Agents | Button |
|---|---|---|
| "Vault locked, 3 agents wait" | Every agent that waits for the locked [Vault](vault.md), in all projects, whatever the scope and the search: one unlock is for all, and the status bar says the same number. Always one card | Unlock…: the unlock dialog |
| "Vault locked" ("No agent waits for it yet.") | None. Quiet: a grey button, the last card, beside the usual empty text | Unlock… |
| "1 wants *npm publish token*" | An open request, with the Vault unlocked: one card per entry, in scope and search | Answer: in Focus, the one that waits longest. Never Allow: the reason must be read first |
| "3 want `pnpm install`" | The same request: same project, same tool, same input. One request is a card too | Allow and Deny; Allow for both and Deny for both; Allow for all 3 and Deny for all 3 |
| "2 have a question" | The question mark (has a question, or Auto mode blocked an action; never a turn that just ended), and prompts `allowedFromTile` refuses: questions, plans, starting an agent. With a plan or a start among them: "2 wait for your answer" | Answer: the first one in Focus |
| "1 stopped with an error" | Status `error` without `resumeBlocked`; not the ones paused or stopped by hand | Resume, for each of them |
| "2 waited for the plan limit" | Status `rate-limited` without `resumeBlocked`, whose `rateLimitResetAt` has passed | Resume, for each of them |
| "2 wait for the plan limit" | The same before the reset, a card per reset time ("Resets 4:00 PM."), and one for those without a time ("When it resets is not known.") | Open: the first one in Focus. Never Resume |
| "3 branches are ready" | Finished work of one project that can merge from here ([below](#merging-from-the-line)) | Merge, Merge all 3: a confirm first |
| "2 are ready for review" | All other finished work that waits for the person ([not what oIDE lands](#work-oide-lands-on-its-own)), of every project, with [why it cannot merge from here](#merging-from-the-line) | Review: opens the first one |

- **The same input** (`requestKey`) is every field with its exact value. Left out is only what does not change what runs:
  the agent's own description of a shell command (`description`, agy's `toolSummary`), and a `cwd` that is the agent's own
  worktree (Codex names it, the other CLIs do not).
- **Allow** (`allowAll` in `actions.ts`) gets the requests that were on the card, checks for each that it is still pending with the
  same input, and sends one `agents.answerPermission` per agent with its own request id: allow once, never a rule. Who
  joined later is not answered. One failure does not stop the rest; the toast says how many got it and names the others
  with the reason.
- **Deny** (`denyAll`) is the same with a refusal: the same checks, one answer per agent on the card with its own request id, the same
  toast ("pnpm install denied for 3 agents"). The agents carry on without it. Only permission cards have it: a plan, a
  question or a request to start an agent is refused where it can be read, in Focus. While either answer is under way both buttons do nothing.
- **Who it is about**: the cards with Allow or Resume, and the one that waits for a plan limit, name their agents ("Coupon field, Keys and 2 more
  carry on.": up to three titles, of more agents the first two). Each title shown is a button that opens that agent in Focus and answers
  nothing; it is one line, cut with an ellipsis, with the whole title in its tooltip. The question and review cards name theirs as text.
- **Why it needs Review**: the review card has a line per reason ("Fix login: changes in files that always need a person."). Work with the same reason
  shares its line, with a count ("Coupon field and Keys (2): not verified by oIDE."; of more than three, the first two titles). Many lines scroll inside the card.
- **What went wrong** (`sharedError` in `asks.ts`): the card of agents that stopped with an error shows the first line of `summary.error` that is not
  empty; with several agents only when that line is the same for all. The text comes from a CLI or a tool, so it is untrusted: shown as text,
  without terminal colours, control, bidi or zero-width characters (`plainText` in `@oide/protocol`), at most 200 characters and two lines. Focus shows all of it.
- **Names of the buttons**: the accessible names of Allow and Deny say what they answer ("Deny for both: pnpm install", with the project when two cards ask the
  same), cut when it is long; the card's title, with all of it, is their description.
- **What is allowed is there in full**: a long command wraps, gets a wider card, and has "Show all" beside Deny while part of it is out of
  view. A tool without words of its own (an MCP tool) shows its whole input, not the summary.
- **Plan limits** ([constraints](constraints.md), rule 6): nothing resumes without the click. The shared 30 s clock (`useNow`) only
  changes the card once the time has passed. Resume asks `canResume` again for each agent on the card, so one that hit its limit again
  meanwhile is left alone. Each of the others starts a new turn, or waits for a slot under Max running ([agent-supervisor](agent-supervisor.md)).
  The reducer drops `rateLimitResetAt` once a turn runs, so a later limit without a time never shows an old one that has passed.
- **Moving cards**: a pointer click within 500 ms after the cards changed does nothing, so a double click never allows or denies the
  card that slid under the pointer. After a keyboard answer the focus goes to the strip, on no button.
- **Light**: hovering or focusing a card lights up its agents (`point` with their ids), and a lit chip lights up the cards of its agents.
  Answered agents stay highlighted for 6 s (`flash`, which leaves the focus and the search alone). Focusing a card clears the selected row, so
  Y and D answer nothing there.
- **No Undo** on Allow, Deny or Resume: the CLI already has the answer ([ADR 0067](../../adr/0067-the-line-is-a-view-of-the-agents.md)).
- Two projects with the same request: two cards, each naming its project. The next line never says what waits behind an agent;
  oIDE cannot count that for every agent.
  With merge cards for two projects, each names its project too.
- **Nothing to answer**: "Nothing waits for you. The line runs on its own." Only when that is so: with a failed gate
  or an error that cannot be resumed it says what the agents wait for ("No request or question to answer. 2 failed their checks, 1 was not
  checked.", `waitText` in `asks.ts`), and with a search that none of those found waits. The reasons are in the order of the rows
  (`waitingAgents`), and **Show them** selects the first of those rows, focuses it and scrolls to it (`focusTile`, as J, K and N do).
- **Cards, and agents on none of them**: a line under the cards says what those agents wait for, in the same words and with its own **Show them**
  ("No card can answer the rest: 1 could not be verified."). An agent on a card behind "and N more" is not counted there, nor is finished
  work while git is still asked whether it can merge. When every waiting agent is on a card there is no such line.
- **Keyboard**: "and N more" and "Show them" are ordinary buttons in the tab order after the cards. When one of them goes away while it has the focus, the
  focus goes to the strip, as after an answer.
- A new request or question also shows its toast on the Line (`promptOnScreen` in `stores/ui.ts`): a row has only a mark, and a
  card names at most three of those who ask. On Tiles there is none, since the tile shows the request.
- Toasts sit above the strip while it is at the bottom (`--toast-lift`, read by `components/frame/Toasts.tsx`).
- A card that is partly out of view scrolls into view when the keyboard reaches it, never on a click.
- A click sends `wall_line_answered` ([telemetry](telemetry.md#workspace-eventsworkspacets)); each answer is a `permission_answered` as well. "and N more" and Show them send `wall_line_rest_shown`.

#### Merging from the line

`lib/mergeAgent.ts` holds the merge that Review and the line share (`mergeAgent`, `mergedToast`), and the rules of the line.

- **What can merge** (`canMergeFromLine`, pure): Verified; needs no person; no known conflict (`mergeConflict`, `baseConflict`); a branch of its own with commits; not pushed to another
  branch; no open or draft pull request; the project's How work lands is Manual (a merge would race the pull requests or the merge
  queue); `git.predictMerge` says clean, into a branch; and no changed file configures agents, git or MCP (`FileDiff.sensitive`, whose
  warning only Review shows). What is not known counts as no. `line/useReadyWork.ts` asks git only about work the summary and the
  settings do not rule out, and again on `git.changed`; until the first answer the strip says "Checking what can merge…".
- **Why it cannot** (`lineMergeBlock`, the first reason that applies): `LINE_MERGE_BLOCKS` lists every reason and `BLOCKED` beside it has its
  text, one map for the review card, the row's tooltip and the toast. The texts read the same after one title or several.
  `useReadyWork` keeps the reason with each piece of work; the strip hands them to the rows (`useNotMerging`), so git is asked once.
  Changed files that could not be read have their own reason, and are not called files that configure agents.
- **The confirm** (`line/MergeReadyDialog.tsx`) lists the titles, the branches and the target as they were on the card, and warns about
  uncommitted changes in the main checkout. Nothing merges before its button.
- **One after another**, oldest first (`mergeFromLine`). Right before each merge everything above is asked again with a fresh
  prediction, because the merge before it moved main. A branch that would conflict, conflicts, fails or changed is skipped, stays as it is, and
  the rest go on. So does everything when the main checkout is on another branch than the one confirmed. With Keep branches current on, a
  merge can send the other branches back to their checks: those are skipped as not verified and can merge once they pass.
- **Main has the last word**, because nobody read this work: `git.mergeLocal { unread: true }` (`unreadCommit` in
  `main/services/git.ts`) refuses unless the worktree is still exactly what the gate verified (its fingerprint), it needs no person, and
  git's own list of the commit's paths (both sides of a rename) has no file that configures agents, git or MCP. It merges
  that commit, not whatever the branch points at a moment later. A merge from Review does not ask this: there a person read the diff.
- One round per project at a time (`useLineMerges`), also when the Wall is left and opened again; the card says "Merging…".
- **One toast at the end**: how many merged, which did not and why, the auto-stash note, and **Push** when the checkout has an upstream.
  No Undo: `landing.revert` only knows merges the merge queue made.

#### Work oIDE lands on its own

In a project whose How work lands is Pull request or Merge into main, Verified work needs nothing from the person.
`landsItself` (`lib/mergeAgent.ts`, pure; `lib/useLandsItself.ts` feeds it from the stores) tells it apart from work that waits.

- Its row stays in Finished and is counted there. Its tooltip and accessible name say "Verified, lands on its own", also in
  [Focus's agent list](screen-focus.md#the-agent-list).
- It is on no card, not among the agents the strip says wait for you, and not in the time finished work has waited for you.
- What still waits for the person in such a project: work that is not Verified or needs a person; in the project folder, or pushed
  to another branch; with conflicts; and any work in a project that is not trusted.
- Merge into main: also all work while the queue holds (Pause too), and work the queue is not going to land now
  (`landing.changed` lists it neither as current, in the batch nor as queued). A landing that failed is tried again after 15
  minutes; until then the work counts as waiting. Before main has told the queue's state, the setting alone decides.
- Pull request: main opens it, or pushes to it, once, right when the work is Verified, and does not try again. So work without a
  pull request lands on its own only for 2 minutes after that (`PR_OPENS_WITHIN_MS`); then it waits, for example when opening failed or the
  project was switched from Manual later. An open one waits when its CI failed or it conflicts and no fix is on its way (`prFix`), or
  when the worktree still has work it lacks after those 2 minutes (`hasPendingForPr`; `useOwnLandingLoader` loads it on the Line).
  A draft, one a person closed, and all work when none can be opened (`git.prAvailable`: no `gh`, or no remote) wait too. Without the forge's
  auto-merge oIDE opens the pull request and a person merges it on the forge; the Line does not count that as waiting.

### What landed and how long steps take

`line/useLineHistory.ts` reads two things in the project scope, `line/lineTimes.ts` (pure) makes the numbers. What is not
known is not shown: a read that fails takes only its own numbers away.

| On screen | Where it comes from |
|---|---|
| Landed today | `agents.listArchived` (pages of 200) until a page passes local midnight, reason `merged` only |
| "4 an hour" | Landings since the first one today, over the time since then. Needs three landings and an hour; the search does not change it |
| "Usually 48m each" | `autopilot.runs` with `range: '7d'`, `startedBy: 'any'`: per run the time in the column's stages (`steps[].ms`, all visits added up), then the median. At most the newest 200 runs. A run still in the column does not count for it. Without runs the step's own help line stays |
| "Usually 6m, now 19m" | The same, and the oldest wait when it is longer |
| How long finished work waits | `steps[].at` of the last step of the agent's open run, for agents in Finished that wait for the person. No run, or one read before the agent finished: no time |
| The sentence in the bar | `lineSentence`: "Slowest step: merging. Finished work has waited up to 19m for you." The first part only when that is longer than usual. When none in Finished waits for the person: "Nothing finished is waiting, but 4 agents need you.", by the count of Needs you, or "Nothing finished is waiting for you." when no agent needs them. No sentence when work waits but no run says since when. Scope only, never the search |

- Stages per column: Working is `setup` and `build`; Checking `checks` and `review`; Finished `landing` and
  `needs_you`. `needs_you` counts as Working in a run whose last gate failed, and `checks` as Finished in a run that
  never had a gate: nothing checked it, it waited for the person.
- Read when the Line opens; then, 500 ms after the last of them, when the scope changes, an agent is archived, or one
  reaches Finished (its wait begins, which only the runs know); and at local midnight, by `useNow`. Never on a timer.
  Leaving the Line drops the numbers.

## Data and performance

- `WallScreen` subscribes to the visible id list and the counts with `useShallow`; each `AgentTile` is
  `memo` and reads only `byId[agentId]`, so an `agents.summary` for one agent re-renders one tile.
- `useNow()` is one shared 30 s clock for every "Running · 14m".
- UI-only state (filter, focused tile, highlighted tiles, compact target) lives in `wallState.ts`
  (`useWall`). Spawn calls `highlightTiles(ids)`: the new tiles get an accent ring for 6 s and focus.
  By touch the page also follows the first one when it moves to another step in those 6 s ([the Line on a phone](#the-line-on-a-phone)).
- Actions (`actions.ts`) toast errors; permission answers always quote the pending `requestId`.

## Empty states

No projects: "Start a project" with Open folder, Clone repository and New repository (each opens
the [New project](new-project.md) dialog on that tab). Projects but no agents: "No agents yet" with
Spawn agent and New project. While no CLI can run an agent, both have the notice of
[screen-spawn](screen-spawn.md#when-the-chosen-cli-cannot-run) above them (`NoCliNotice`): a CLI that only needs a sign-in
is named first, else Claude Code. It waits until every CLI answered. A filter with no match: "No agents match
this filter" + Show all.

## Decisions

- **N on the Wall focuses the tile** instead of opening Focus (the canvas link goes to Focus): the
  inline prompt lets Y / D answer without leaving the Wall; Enter opens Focus. The header has no
  "Next that needs you" button (removed 2026-11-27 as redundant with the Needs you chip and N).
- **Mode badge only when it differs from the default mode**; the canvas draws none, the brief asks
  for one (Bypass must always be visible).
- **Subagent chip colour = status, letter = model**, as drawn; the letter is grey on the canvas.
- **Sidebar agent rows select the tile** (the canvas highlights the selected session), they do not
  navigate.
- **Footer "2 files · 1 doc artifact"** is not reproduced: there is no per-agent artifact count; the
  diff stat is shown instead.
- Tile order is the store's (creation time), not the canvas order.
- **Sidebar agent names wrap to two lines** (`line-clamp-2`) instead of the canvas's single line: the
  canvas lists short labels ("Window shell layout"), ours are the agent's goal, and one line cut them
  to "Build the window shell lay…" (design review W3).
- Mode badge words match Spawn and Settings: "Edit automatically", "Plan mode", "Manual", "Auto",
  "Bypass", with a `title` that explains the mode.
- Activity box 108px border-box (= the canvas's 92px content-box + padding, five 1.6-leading lines);
  the prompt, question, review, queued and error boxes are 92px border-box, as drawn.
- Queued tiles are not dimmed; only the body box is (`opacity-80`); the "Queued" label is `ink-3`.
- The Tiles header is one row while it fits. The title and the search box give way first; without room for them (windows up
  to about 1440px with the sidebar and the aside open), the search and Spawn agent take a second row, so nothing is cut off.
- With no project open, the header "Spawn agent" is hidden (Spawn needs a project) and the empty
  state offers only "Open project"; the Artifacts aside lists only artifacts of open projects.
- Plan meters show only from the CLI's `rate_limit_event` utilization (status bar, see [desktop-shell](desktop-shell.md), ADR 0007).
- A tile whose prompt was cut off by quitting oIDE (`AgentSummary.interruptedPermission`, while the agent is idle)
  shows "oIDE closed while waiting for your answer; send a message to continue." and the tool it asked for
  (`tileBodyKind` → `interrupted`).
- Queued spawns from any caller (IPC, extensions) appear at once: the supervisor publishes the queued summary.

## Mock fixtures

`pnpm --filter @oide/desktop dev:web` shows the six canvas agents on the Line. `&view=tiles` or `&view=line` picks the view (`?wall=states` opens on Tiles, the rest on the Line). Add `?wall=states` for queued,
rate-limited, error, paused, waiting-on-a-job and Bypass tiles; `?wall=line` for the Line view with about 30 agents in
every state, what landed today and the runs behind the usual times, `?wall=line-held` for it with both banners; `?wall=empty` and `?wall=no-projects` for the empty
states (`lib/mock/wall.ts`). `agents.spawn` in the mock creates queued agents that start under
Max running and stream activity.

### The line in narrow and zoomed windows

Added 2026-12-27 (design: the 760px layout of the oIDE Design). At 200% zoom a 1100px window has room for 550px. The box
around the Line's `<main>` has what the rail and the Projects sidebar leave, and at least 360px (`MAIN_MIN_WIDTH`), so a
small window shrinks the sidebar to its 200px first. Where even that does not fit (1100px at 200%: 494px beside the rail),
the Line takes what is left, 294px, and is not cut off as Tiles is. When the box is at most 704px wide
(`wall-narrow:`, a container query, or a [phone](phone.md#a-turned-phone); a window of about 1008px with the default sidebar), the page scrolls as a whole
and stacks:

- The bar wraps, its sentence last on a line of its own; notices show in full.
- The river is 84px high. A chip is its mark and number. When Finished has all five, Being fixed goes. Checking's chips have no mark, so they go, all but not checked; Running's goes when
  Working is at most 240px wide (a box of 560px), and at 190px (a box of about 440px) the other four close up. With a plan
  limit or turns that ended or failed work this starts earlier, and Turn ended's chip goes after Running's.
- The answer cards come next, a row of 210px cards that scrolls sideways.
- The columns stack below, each with its heading and help on one line and its rows in two text columns.

The cards stay after the columns in the DOM and move with CSS `order`; `reading-flow: flex-visual` on the Line makes Tab
follow the screen. The strip has a box around it for that: Chromium's Tab passes by a `reading-flow` item with
`tabindex="-1"` and everything in it.

### The Line on a phone

Two questions, as everywhere ([phone](phone.md#two-questions-two-variants)), and one hook that asks both: `useRowText()` (`lib/phone.ts`) is
true by touch, where nothing hovers, and in a window under 480px. With a mouse from 480px on nothing differs from the section above.

- **One agent per row** under 480px (`max-[480px]:columns-1!` in `LineColumn.tsx`). The query is the window's, not the box's: with the
  sidebar beside it a window of 700px leaves the box less than 480px too.
- **A row says what its tooltip says elsewhere** (`RowReason` in `components/LineRow.tsx`): the title in up to two lines, then the status with its
  time, the gate's reason, why it cannot merge from the Line, and what it waits for: the request, the question (two lines of them) or the
  error's first line (`errorLine` in `asks.ts`). Not the latest activity of work that goes on. A landed row says when it merged.
- **The menu** opens from a visible "…" beside the row (`openFrom`) and by a long press. Landed rows have no menu, so no "…".
- **44px** by touch: rows, landed rows, "…" and chips, in [Focus's list](screen-focus.md#the-agent-list) too.
- **The river's chips** are not on the river but in a row under it (`RiverChips` in `River.tsx`), all of them, Running and Checking's too,
  each with its mark and full words. The row scrolls sideways and fades out at the right edge, so it shows that it goes on.
- **Answer cards** are 84% of the row wide under 480px, so the edge of the next one shows; a card alone has the whole row.
  The row shows its first card, also when others come in before it, until the person swipes to another card; then it stays on that one
  until they swipe back. Scroll snapping alone would follow the card that was first (`away` in `AnswerStrip.tsx`).
- **An alarm's** button stands under its text (`phone:flex-wrap` in `LineAlarms.tsx`).
- **A new agent stays in view** by touch. Spawn scrolls to its row in Queued; a moment later it starts and has a new row at the end of
  Working, often below the window, so the page scrolls to that one too (`Wall/index.tsx`). It goes to the middle of the page
  where it can: toasts lie over the lower edge. It stops when the person touches the page, or
  after the 6 s of the highlight. One that waits in the queue is shown there. With several attempts it is the first one.
- **A tablet with the wide line** (a box from 705px) has narrow columns: its rows are 44px high with the title in two lines, without
  status text and "…"; the menu opens by a long press, and the river is 84px high to leave the columns room for the chips' row.

`e2e/phone-line.spec.ts` covers it by tapping at 390 × 844 and 360 × 800. `?wall=line-held` in a phone-sized window shows every state at once.

## Tests

`screens/Wall/startView.test.ts` (the view Agents opens on, over restarts, and with settings from before the Line),
`screens/Wall/logic.test.ts` (summaries, activity parsing, permission view, filters, body kinds) and
`screens/Wall/Wall.test.tsx` (jsdom: tile statuses, rate-limit/error tiles, live store updates,
filters, Allow / Always / Deny and Y / D send the exact request id, a cut-off request that must be shown first, reply, compact confirm, J / K / N /
Enter / Esc; the tile's right-click menu (status-dependent items, Stop, Archive with Undo, Copy branch name); a subagent chip's
right-click menu (Open and Stop subagent while it runs, no Stop once it is done, `agents.stopSubagent` with the agent and subagent ids,
Copy name, never the tile's menu as well); artifact agents get no tile, count nowhere and are skipped by J / K / N, while a worktree agent an
artifact agent started stays). `screens/Wall/line/LineView.test.tsx` covers the Line view: a change to one of 60 agents renders its row only, columns, counts, search, scope, the Projects sidebar (adding and selecting a project, clicking an agent), rows,
tooltip, menu, keys, the dialog Y opens for a cut-off request, notices, empty states, landed rows, usual times and the bar's sentence. `River.test.tsx` covers the picture's name, the chips, light, pin and Esc; `riverPath.test.ts` the shapes. `asks.test.ts` covers which requests are the same, the order of the cards, who they name, the error's first line, and what the agents wait for that no card can answer;
`AnswerStrip.test.tsx` each kind of card (the Vault's too; `e2e/vault-waiting.spec.ts` unlocks from it after a restart, on the desktop and by tapping at 390 × 844), the confirm before a merge, projects that land another way (`lib/mergeAgent.test.ts`: each reason not to merge and its text, the order, skipped branches and the toast), the reasons on the review card and in the tooltip, `allowAll` and `denyAll` (skipped, late and failing agents), the names of Allow and Deny, the agents' names and the error, no Deny on plans and questions, the double click, the light, the empty texts, "and N more" and Show them (also by keyboard). `screens/Wall/line/useLineHistory.test.ts`
covers what is read and when (today's merges, pages, scope, live archive, midnight, no repeated read) and the numbers.
`screens/Wall/components/ProjectSidebar.test.tsx` covers the sidebar's Pull button, menus, legend and extension icons, a click on an agent in Archived, and the sheet on a phone.

## Archived agents

Finished agents leave the tile grid for **Wall › Archived** instead of disappearing (ADR
[0010](../../adr/0010-archive-agents-instead-of-deleting.md)). The toggle next to the title reads
"Line · Tiles · Archived (N)" (N for the current project scope); the command bar has "Show archived agents".

| Goes to Archived | Reason | Worktree |
| --- | --- | --- |
| Merge locally (Review), fully merged | `merged` + merge commit | Settings › Agents › Clean up (right away / after 7 days / never) |
| Its pull request merged on GitHub (see below) | `merged` + the PR's merge commit | same, but never deletes uncommitted work |
| Source control › Remove worktree (`agents.remove`) | `discarded` | deleted |
| Status `done` | `completed` | kept |
| Archive on a finished or stopped tile, or in the Focus header | `archived-by-user` (`completed` when done) | kept |

The "Archived …" toast after archiving has an Undo action that unarchives the agent (`unarchiveAgent` in `stores/archive.ts`).

Archive is offered for `has-question`, `turn-ended`, `waiting-on-job`, `ready-for-review`, `paused`, `stopped`, `rate-limited`,
`error` and `done`; main refuses it (`conflict`) while the agent is working. An archived agent's row,
summary (`summary.archived = { at, reason, mergeCommit?, worktreeRemoved }`) and transcript stay in the
database; it is not in `agents.list`, so it never counts toward Max running, the Wall filter counts, the
status bar or the project counts.

The list (`components/ArchivedList.tsx`, TanStack Virtual, pages of 50 from `agents.listArchived`
with an `{ at, id }` cursor) shows title, outcome badge (Merged / Completed / Discarded / Archived),
project · branch, ended date, merge commit, "worktree deleted", +/− lines and the CLI-reported cost,
newest first, with a title search. Rows: Open (Focus, read-only: transcript from `agents.events`,
header with Unarchive and Delete permanently, no composer), Unarchive (`agents.unarchive`: back on the
Wall, stopped; Resume respawns with `--resume`, or is replaced by "Can't resume" when the worktree is
gone, `summary.resumeBlocked`), Delete permanently (`agents.deletePermanently`: main shows a native
confirmation, then deletes the row, its events and any leftover worktree). Store:
`stores/archive.ts` (`agents.archived` adds, an `agents.summary` for a held id means unarchived,
`agents.removed` deletes).

Right-click an Archived row, or press the Menu key / Shift+F10 on it or on one of its buttons (the row is focusable),
for the archived agent menu (`agentMenuItems`, surface `wall_archived`): Open, Unarchive, Run again, Rename…, the copy
and worktree items, then Delete permanently…; never Stop or Archive.

**Interrupted.** Agents that were working when oIDE quit or crashed come back on the Wall as
`stopped` with `summary.interrupted = { reason: 'restart' | 'crash' | 'mcp-down' }`: status label
"Interrupted", a body that says why and the last step, Resume and Archive. They are resumed
automatically (except `mcp-down`, resumed on the next good start); the flag clears once the process
runs again.

**Pull requests.** `summary.pr = { number, url, state, mergeCommit? }` comes from the user's own `gh`:
set when `git.openPr` succeeds and whenever a lookup finds a PR for the branch, also one opened
outside oIDE. Tiles, the Focus header and Review show "View PR #12" with an Open / Draft / Merged /
PR closed badge (opened through the external-link allow-list); "Open PR" shows only without a PR, and
`git.openPr` is idempotent (an existing open PR is returned with `existing: true`, also after gh's
"already exists"). `main/services/pr-watch.ts` polls only open and draft PRs (plus one discovery
lookup per finished agent per session), one at a time, after the background fetch (Settings › Agents
› Fetch interval) and on window focus (at most every 2 minutes); never offline, never without gh or
for untrusted projects; a gh error stops the round and backs off (interval × 2^n, at most 2 h). A
merged or closed PR the agent did not know yet must hold its branch (`prHoldsBranch` in `@oide/git`:
the branch head is the PR head or an ancestor of it, fetching `refs/pull/<n>/head` once when the head is
missing; undecidable, or git itself failing, counts as no): `gh pr view <branch>` also answers with an
older agent's PR on a reused branch name, which is ignored (not stored, no archive, and landing opens a
new PR instead of skipping). The worktrees list (Source control) applies the same check before it shows
or stores a finished PR. A gh too old for the CI fields is still asked for `headRefOid`; one that
rejects that too gives no head commit, so finished PRs found by name are never trusted there (archive
by hand). A merged PR archives the agent (reason `merged`, process stopped, cleanup as for an in-oIDE merge,
including the 7-day sweep) and toasts "PR #12 merged · <title> archived". A closed PR only shows its
badge; Archive stays on the tile.

**Opened on its own once Verified (landing, 2026-12-01).** Settings › Agents › "Open pull requests on
their own" (`agents.landing.openPr`, `never` by default, local only; [ADR 0038](../../adr/0038-landing-policy.md),
[verification](verification.md#landing-open-the-pull-request-once-verified)): when an agent's work
reaches Verified, main's `GitService.autoOpenPr` runs the Open PR path itself (or Push to PR when an
open PR lacks the work), once per verified fingerprint. The tile then shows View PR and the CI state
as after a click; the toast "Opened PR #12 for <title> (verified)" offers View (`notify.url`).
`summary.pr.openedBy = 'oide'` marks such a PR (kept by `setPr` across later lookups of the same PR):
the PR badge's and View PR's tooltips say "Opened by oIDE after verification". A failing `gh pr create`
is one warning toast with gh's reason, never retried for the same fingerprint; Open PR stays.

**Auto-merge through the forge (landing, 2026-12-01).** Settings › Projects › "Ask the forge to merge
verified pull requests" (`agents.landing.autoMerge[projectId]`, off by default, local only, trusted
projects; [ADR 0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge)). The PR lookup also
asks for `autoMergeRequest` (an older gh that rejects it keeps the other fields; auto-merge is then
unknown and never asked for) into `summary.pr.autoMerge = { on, method?, byOide? }`. After auto-fix, the
watcher's `onPr` hands each PR to `GitService.autoMergePr`, which runs `gh pr merge <n> --auto
--squash|--merge|--rebase` once for a PR oIDE opened (button or landing; `pr-opened:<agent>` in
`ui_state`), open, whose head commit's tree is the tree the agent was Verified on, with no path that
needs a person, on a base branch that requires a check or a review. oIDE never merges itself; GitHub
merges once its rules pass, and the watcher then archives the agent with reason `merged` as for any
merged PR. A new head that is not the verified work (a push, a PR fix on its way, the gate running
again) turns the request off (`--disable-auto`) and it is asked again once the new head is Verified.
The PR badge shows **Auto-merge on** (tooltip "oIDE asked GitHub to merge this when its checks pass"
when oIDE asked); gh refusing is one warning toast with its message, and that project backs off
(10 min × 2^n, at most 2 h).

**CI checks on a PR (2026-11-27).** The same `gh pr view` lookup asks for `statusCheckRollup` (an
older gh that rejects the field is asked without it from then on) and counts it into
`summary.pr.checks = { state: pending | success | failure, total, completed, failed }`
(`summarizeChecks` in `packages/git/src/gh.ts`; check runs finish at `COMPLETED`, commit statuses
once not `PENDING`/`EXPECTED`; skipped and neutral count as passed). Open and draft PRs only. Next to
the state badge, `PrChecks` (`components/PrLink.tsx`) shows an amber pulsing dot and "7/9" while
checks run, a green check and "9/9" when all passed, a red mark and "2 failed" when some failed (the
dot turns red as soon as one fails, even while others run), and an amber mark and "did not run" when every
failed check produced no result about the code (no runner, or cancelled because another job failed:
`checks.notRun`, [CI that did not run](autopilot.md#ci-that-did-not-run-no-runner-knock-on-cancels)); its
tooltip names each one ("CI did not run Unit tests (macos-latest): no runner"). Clicking opens the PR's
Checks tab, where a person reruns the jobs. While
any PR has running checks, the git service runs `poll('checks')` every minute for just those PRs (same
offline / gh / trust / backoff rules); after Open PR or Push to PR the old checks are dropped and the
PR is watched up to 10 minutes for new ones to start.

**PR auto-fix (2026-11-29).** Settings › Agents › "Fix pull requests on their own" (`agents.autoFixPrs
= { conflicts, ci }`, both on by default) hands a broken PR back to its agent without the user typing
"Fix conflicts" or "Fix CI". The lookup also asks for `mergeable`, `headRefOid` and `baseRefName`
(`summary.pr.mergeable` = mergeable | conflicting | unknown, `headSha`, `baseBranch`), and
`summarizeChecks` names up to 20 failed checks with their https details link (`checks.failing`).
After every lookup `PrWatcher` calls `onPr` → `GitService.autoFixPr`: when an open or draft PR is
`conflicting` (first: CI may not run on a conflicting PR) or its checks ended in `failure`, and the
agent's turn is over (`ready-for-review`, `done`, `stopped`; never while it works, waits on a
question or permission, is paused, rate-limited or already resolving conflicts), in a trusted project
with its own worktree, oIDE sends it a message of its own (transcript "Sent by oIDE"; `agents.send`
refuses both kinds from the renderer): `merge-conflicts` with `pr` set (merge `origin/<base>` after a
fetch, files predicted with `git merge-tree` in the worktree against `origin/<base>` freshly fetched
first, best effort with a 30 s cap and skipped when the project was fetched in the last 2 minutes,
because GitHub judges the conflict against its base as it is now), or `ci-failure` (failed checks as
JSON-quoted data, `gh pr checks` / `gh run view --log-failed`, "fix the cause, never skip or disable
tests, change nothing for a flaky or unrelated failure, never push or force-push"), listing only the code
failures: jobs that never ran or were cancelled by another job's failure are left out, and a PR whose
CI failed only that way wakes nobody ([CI that did not run](autopilot.md#ci-that-did-not-run-no-runner-knock-on-cancels)). A stopped agent is
resumed with `--resume` under Max running. `summary.prFix = { kind, pr, headSha, attempt, submitted }`
shows "Fixing CI" / "Fixing PR conflicts" on the tile. When the agent calls submit_for_review the fix
is marked submitted, and once it stops working oIDE runs Push to PR (commits leftovers, plain push)
and toasts "Pushed <title>'s CI fix to PR #12"; the new head's checks are watched as after any push. With the
verification gate on, that push waits for the gate to reach Verified (see [Verification gate](#verification-gate)).
A fix the agent ended without submitting is dropped (the user takes over). Each problem is sent once
per PR head commit (`ui_state` key `prfix:<agentId>`, survives restarts), and at most 3 of a kind in
a row per PR (reset when the PR is mergeable again or CI passes): the 4th toasts "… after 3 fixes by
<title>. Over to you." Conflicts are seen on the background fetch interval or window focus (GitHub
computes `mergeable` lazily, so the first lookup may say `unknown`); CI failures as soon as the
running checks finish. Tests: `services/git.test.ts`, `services/pr-watch.test.ts`,
`packages/git/test/gh.test.ts`, `agent-core/src/messages.test.ts`.

**Reload rehydration (bug fixed 2026-11-25).** A live agent vanished from the Wall ("No agents yet",
"0 sessions") while it kept running in main. Cause: in dev, a Vite hot update that re-ran a store
module (any edit to it or to `packages/protocol`, which every store imports) gave the components a
new, empty store while `startStores()` had run once and kept loading and feeding the old one.
`lib/boot.ts` is now the HMR boundary for the stores it wires and reloads the page, so
`startStores()` rehydrates from main. Also: `agents.load()` retries with backoff (250 ms to 8 s) and
the Wall shows "Couldn't load your agents" with Retry instead of an empty state; a summary that fails
the IPC contract is repaired (invalid optional fields and list items dropped) or left out and logged
once, so one bad agent never empties `agents.list`; unreadable rows are skipped at restore. Tests:
`stores/rehydrate.test.ts`, `screens/Wall/Archive.test.tsx`, `screens/Focus/Archived.test.tsx`,
`test/integration/archive.test.ts`, `services/pr-watch.test.ts`, `e2e/archive.spec.ts` (reload with a
live agent, archive → Archived → unarchive).

## Verification gate

[ADR 0036](../../adr/0036-verification-gate.md), [verification](verification.md#the-verification-gate).
When a branch agent submits for review, oIDE checks the work and sends failures back before calling it
ready. The tile reads `AgentSummary.verification`:

- Badges: "Checking" (the project's checks run), "In review" (an independent reviewer reads it),
  "Fixing checks" or "Fixing review findings" (oIDE sent the failures back and the agent works on
  them), "Verified" (green), "Gate failed" (amber), "Checks did not run: merge main" (amber; the
  project declares checks but none ran, so it is not Verified; ": accept them" or ": turned off" when
  that is why, [checks-missing](verification.md#checks-did-not-run-checks-missing)). The tooltip gives
  the round ("Round 2 of 3"), the reason when there is one, and what the state means.
- While checking or reviewing, the tile says "Verifying" and lists the steps (checks, review) with
  their state. It counts under Running, not Review, and the filter chips follow. A `failed` gate and
  `checks-missing` count under Needs you (the `N` key goes to it). A `verified` agent counts under Review as before.
- Overloaded machine ([verification](verification.md#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)):
  the steps say "Checks: waiting for the machine" while the gate's run waits for room, and the badge
  "Checks retry later" (steps: "retry in 2 min") after a failure that looked like the machine. Agents
  held for one line alarm carry "Line problem" instead of "Gate failed", count once under Needs you, and
  share one banner above the tiles (All and Needs you): "The same tests fail in N agents", the shared
  test files, a button per agent that focuses its tile, and **Run their checks again**, busy while they run,
  which then names the agents that could not start and why (`LineAlarmBanners` in
  `components/LineAlarms.tsx`, grouped by `lineAlarms` in `stores/agents.ts`).
- A changed checks list ([verification](verification.md#a-changed-checks-list)): agents held because their
  project's `.oide/checks.json` changed and is not accepted here carry "Checks list changed: accept it",
  count once per project under Needs you, and share one banner per project above the tiles (All and Needs
  you): "The checks list of <project> changed", a button per held agent, and the list with **Accept**
  (`ChecksListHeldBanners` in `components/ChecksListHeld.tsx`, `heldForChecksList` in `stores/agents.ts`).
  A project whose checks were never accepted says so instead of "changed"
  ([first time or changed](verification.md#first-time-or-changed)).
  A check run still in the queue waits for the accept the same way: "Checks: changed, accept them" in the steps,
  under Needs you instead of Running, in the same banner.
  Accepting runs every held gate again.
- While `fixing`, the agent is working on the fix turn like any agent; the badge tells why.
- The gate waits while the agent is working, paused, rate-limited or resolving merge conflicts. A user
  message, Stop, Pause, Send feedback or Ask to resolve conflicts takes over: the badge goes away and
  the next submit starts again.
- Notifications: with the gate on, "ready for review" fires when it ends ("<title> is ready for review ·
  Verified", or a warning with the reason for a failed gate), not on the first submit. At the bound a
  warning toast says "<title> still fails its checks after 3 rounds. Over to you." (or "still has
  review findings after 3 rounds").
- PR auto-fix (above): a builder with an open PR that submits a CI or conflict fix is pushed only once
  the gate is `verified` or when the gate does not apply. A conflict fix goes up earlier, once its
  checks passed and only the reviewer is left ([verification](verification.md#pr-auto-fix-interplay)).
  A `failed` gate leaves the push to the user (warning toast), and auto-fix sends no new PR problem
  while the gate works.

The gate does not apply to agents in the project folder, artifact agents, reviewers or untrusted
projects; their tiles are unchanged.

## Reviewer agents

[ADR 0034](../../adr/0034-reviewer-agents.md), [verification](verification.md). While a review runs, the
reviewer is an agent on the Wall like any other (`AgentSummary.reviewOf` = the builder's id), titled
"Review: <builder title>", with a "Reviewer · Antigravity" or "Reviewer · Claude Code" badge in the badge row naming its CLI and, in its
tooltip, the builder (an Antigravity reviewer shows no separate Antigravity badge). It runs in a
throwaway worktree, never asks the user anything (every permission request is denied at once), and its
turn ending raises no notification. When the review ends it is archived (reason completed) and its
worktree is deleted; the transcript stays in Archived. The builder's tile shows its latest verdict
(`AgentSummary.reviewVerdict`): "Review: pass" or "Review: fail · N findings" (N = the verdict's finding
count), or "Review: fail · 1 of 4 criteria unmet" when acceptance criteria were unmet (`verdictLabel`); its tooltip
starts with the CLI that reviewed ("Reviewed by Antigravity", `reviewedByLine`). A review that ends without a verdict shows a warning toast. Start a review from
[Review](screen-review.md#request-a-review).

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `wall.keyboard` (the view switch, on the Line and Tiles: the triage keys), `wall.project-scope` (first project row: scope and right-click actions), `wall.archived` (the Archived switch), and on tiles `wall.permission`, `wall.review`, `wall.context` (the context ring past the warn level), `wall.subagents` and `wall.resume`. Tile tips are mounted on every tile; only the first copy shows.
