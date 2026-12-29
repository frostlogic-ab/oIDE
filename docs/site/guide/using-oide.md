# Using oIDE

oIDE is one window with a left rail of screens, a 44px header and a status bar. On a phone ([web mode](run-on-a-server.md)) the
rail is a bar at the bottom: **More** has the other screens, and **More > Status** has what the status bar shows, with the buttons to
pause Autopilot, landing and notifications. A dot on More says that something there needs you. The core loop:

1. **Spawn** an agent (or several attempts) with a goal.
2. Agents work in their own git worktrees. The **Wall** shows every agent and surfaces what needs
   you: permission prompts, questions, finished work.
3. **Review** an agent's diff, send inline feedback back to it, then open a pull request or merge
   locally from **Source control**.
4. The worktree is cleaned up after the merge (right away, after 7 days, or never: your choice).

## Screens

| Screen | What it is for |
| --- | --- |
| [Wall](/guide/screens/wall) | Every agent across every open project, one tile each |
| [Focus](/guide/screens/focus) | One agent in depth: transcript, subagents, composer, inspector |
| [Spawn](/guide/screens/spawn) | Start agents: goal, context, project, worktree, mode, models, techniques, tools |
| [Source control](/guide/screens/source-control) | Projects, agent worktrees, overlaps, sync, commits |
| [Vault](/guide/screens/vault) | Tokens, logins and SSH keys that agents can use, but only when you allow it |
| [Review](/guide/screens/review) | An agent's diff with inline comments, PR and local merge |
| [Files](/guide/screens/files) | Browse main or any agent's worktree, edit with Monaco, see who is changing what |
| [Artifacts](/guide/screens/artifacts) | Local designs, docs and whiteboards that you and agents read and write |
| [Marketplace](/guide/screens/marketplace) | Extensions and custom MCP tools |
| [Settings](/guide/screens/settings) | Claude Code, models, agents, techniques, permissions, projects, updates and more |

## Project scope

The Projects sidebar on the Wall, and the scope switcher in the header of Source control, Files and
Artifacts, share one scope: **All projects** or a single project. Picking a project in one screen
scopes the others too.

## Keyboard

| Key | Action |
| --- | --- |
| Ctrl/Cmd+K | Command bar (screens, agents, extension commands) |
| J / K | Next / previous agent |
| N | Next agent that needs you |
| Y / D | Allow once / deny the focused agent's permission prompt |
| Enter | Open the focused tile in Focus |
| Shift+Tab | Switch the agent's permission mode (as in the CLI) |
| Ctrl/Cmd+Enter | Send a message, or spawn from the Spawn dialog |
| Esc | Back or close |
| Alt+Left / Alt+Right, or the mouse's back / forward buttons | Go back / forward |

The full list is in **Settings > Keyboard shortcuts**.

## Notifications

oIDE shows a desktop notification when an agent needs permission, has a question, is ready for review
or ends its turn, or hits an error (each can be turned off in **Settings > Agents**). Clicking it brings the window forward.

For some quiet, click the bell in the status bar and pause notifications for 1 hour, 4 hours or until tomorrow
(08:00), or ask the orchestrator: "pause notifications for an hour", then "resume notifications" to hear it again.
During a pause nothing pops up and the orchestrator says nothing aloud; its replies still show in its panel. The bell
turns amber and crossed out while paused; click it and choose **Resume notifications** to end the pause early. The
command bar has the same: **Pause notifications for 1 hour**.

## The orchestrator

The orchestrator (the agent you talk to, which runs oIDE for you) has one thread: it goes on for weeks, and you never need
to start a new chat. oIDE keeps its memory small by itself, and it can look up what you said before.

You can talk to it before you add a project: ask what oIDE does, or ask it to help you add your first one.

## Schedules

Some work comes back on its own: bump the dependencies every Monday, run a lint every night. In
**Spawn**, describe it as usual and choose **Save as schedule…**, then pick when it runs: daily at a
time, on chosen days at a time, or every few hours. Each run starts a new agent in its own worktree, on
your plan, in the mode you chose (never Bypass), with the same limits as Autopilot; it still asks you for
permissions in a mode that asks. Manage schedules in **Settings > Agents > Schedules**: switch them on or
off, Run now, Edit or Delete.

Schedules run only while oIDE is open. A time that passes while oIDE is closed or the computer is asleep
is skipped, not caught up, and a run is skipped while the previous one is still on the Wall. For
always-on, run oIDE in web mode on a server.

## Plan limits

Agents beyond **Settings > Agents > Max running** (default 3, counted across every account and CLI on this computer) wait in a queue. When the CLI reports
a rate limit, the tile shows "Paused by plan limit" with the reset time; oIDE never retries on its
own. Resume it yourself when the limit resets.
