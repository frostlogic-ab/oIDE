# Agents and permissions

## What an agent is

An agent is one `claude` CLI process that oIDE starts for you, in its own git worktree, driven
through the CLI's streaming JSON mode (`--input-format stream-json --output-format stream-json`).
It is your own installed CLI, unmodified, using your own sign-in. oIDE reads the events it prints
(text, tool calls, usage, subagents) and sends it your messages.

Each agent has a CLI session id. The first launch uses `--session-id`; every later launch (Resume
after Stop, after a crash, after restarting oIDE) uses `--resume`, so the conversation continues.

## Lifecycle

| Status | Meaning |
| --- | --- |
| Queued | Waiting for a free slot (Settings > Agents > Max running, default 3, one limit for the whole computer across every account) |
| Starting / Running | Working |
| Needs permission | Waiting for you to answer a permission prompt |
| Has a question | The turn ended with a question for you: it is waiting for your reply |
| Turn ended | The turn ended without submitting for review and without asking anything, or was cut short. Read its last message, then reply or archive it |
| Waiting on a job | The turn ended, but a command the agent started (a publish, a build, a dev server) still runs in the background. It needs nothing from you: the agent carries on when the command ends, and you hear about it only if it does not |
| Ready for review | The agent called `submit_for_review` with a summary and the checks it ran. A later reply that only reports status (no question) keeps it here. An artifact agent gets here when its turn ends with a report of what it changed instead of a question |
| Paused / Stopped | You paused or stopped it; Resume continues the session |
| Paused by plan limit | The CLI reported a rate limit; oIDE shows the reset time and does not retry |
| Error | The process exited with an error; Resume restarts it with `--resume` |

Idle agents (has a question, turn ended, waiting on a job, ready for review) do not hold a running slot, so replying to them
works even when the cap is reached.

## Permission modes

| Mode | CLI value | Behaviour |
| --- | --- | --- |
| Manual | `default` | Asks before edits and commands |
| Edit automatically | `acceptEdits` | Edits files without asking; still asks for commands |
| Plan | `plan` | Plans first, no changes |
| Auto | `auto` | The CLI's auto mode (default in oIDE) |
| Bypass | `bypassPermissions` | No prompts at all. Only when **Settings > Allow Bypass** is on, for Claude Code agents, in a worktree or in your project folder (where it edits your checkout without asking). The tile carries a red warning badge. |

Change an agent's mode from its Focus header or with Shift+Tab. oIDE sends the change to the
running CLI; if the CLI cannot take it live, oIDE interrupts and resumes the session in the new mode.

## How prompts reach you

oIDE passes the CLI `--permission-prompt-tool mcp__oide__permission_prompt`, a tool on oIDE's own
MCP server (bound to 127.0.0.1, with a per-agent secret). When the CLI wants to run something that
is not pre-allowed, it calls that tool and waits. oIDE shows the request on the tile and in Focus:
which agent or subagent asks, and exactly what (the command, the file, the URL).

- **Allow once**: this call only.
- **Always in &lt;project&gt;**: saves a rule such as `Bash(npm test)` to the project's
  `.oide/permissions.json`, so future agents in this project are not asked again. Agents already
  running in the project stop asking for it too, from that moment (prompts already waiting for the
  same rule are allowed at once). The button is greyed out when no rule can be saved: a command with
  `:`, `*`, `,`, quotes or parentheses, a tool marked "asks first" or covered by an ask rule, and
  edits to `.oide/`, `.claude/` or `.mcp.json`, which always ask.
- **Deny**: the CLI is told no and continues.

An answer is accepted only for the exact pending request. When oIDE quits, every pending prompt is
denied.

### When Auto mode blocks an action

In Auto mode the Claude Code CLI decides on its own which actions are safe. When its classifier
blocks one (piping a download into a shell, for example), the agent is not asked through the prompt:
it is told no, and usually stops to explain. oIDE shows you what happened, in Focus and in an
artifact's Agent panel:

- The tool line in the transcript reads **Blocked by Auto mode**. Expand it to see the reason the
  classifier gave and its full message.
- A banner above the message box says **Auto mode blocked** and names the action, with two buttons:
  - **Retry and ask me** switches the agent to Manual and asks it to try that exact action again.
    In Manual the action comes to you as an ordinary permission prompt, so you decide: Allow once,
    Always in &lt;project&gt;, or Deny. The mode picker now shows Manual; set it back to Auto
    whenever you like. Retry never switches to Bypass.
  - **Dismiss** hides the banner. Your next message to the agent starts a new turn without it.

Writing to the agent or changing its mode yourself also clears the banner.

### The Vault asks in every mode

A request to use an entry of [the Vault](/guide/screens/vault) is not a permission prompt. Whatever the agent's mode, Auto and Bypass
included, it waits for you unless you gave access to that entry before. "Allow all", the rules below and the orchestrator do not answer it, and nothing about
it is saved in `.oide/permissions.json`. See [Answer a request](/guide/screens/vault#answer-a-request).

## Rules and defaults

Rules use the CLI's own syntax (`Edit`, `Bash(npm test)`, `mcp__server__tool`) and are passed as
`--allowedTools` and `--disallowedTools`:

| Where | What |
| --- | --- |
| Settings > Permissions > Defaults | Edit files, shell commands, network: allow, ask or block |
| Settings > Permissions > Rules for a project | Always allowed / always denied, stored in `<repo>/.oide/permissions.json` |
| Extensions | Tools labelled "read only" are pre-allowed in projects where the extension is on; "asks first" tools never are |

Untrusted projects keep their deny and ask rules, but their allow rules are ignored.

## Subagents

oIDE never starts subagents itself; the lead agent does, through the CLI's Agent tool. With a
**routed** strategy (the Balanced preset), oIDE gives the CLI subagent definitions (`--agents`) for
simple, standard and complex tasks, each with its own model and effort, and the lead picks one per
task. oIDE shows each subagent's status, transcript, tokens and context ring, and which subagent a
permission prompt comes from.

## Plan limits

oIDE respects your plan's limits: it queues agents beyond Max running, shows rate-limit errors
clearly with the reset time, never retries in a loop, and shows how much of an agent's tokens its
subagents used. Usage percentages appear only when the CLI reports them.

## Autopilot: agents for the cards you approve

On a kanban board, the **Autopilot** switch in the board's header makes the board a queue: oIDE starts an
agent for each card you move into the board's queue column (or approve there), one at a time, with no
further click.

- Only cards **you** approved start, and only while they read as you approved them. A card an agent
  moved into the queue, or whose text an agent changed, never starts until you approve it again.
- To approve cards that wait in the queue, choose **Approve** in a card's menu, or click **Approve 3 cards…** beside
  the Autopilot line: it lists them with their text, and approves only the ones you tick.
- You can also ask the orchestrator (the agent you talk to, which runs oIDE for you) to approve cards:
  "approve the login card". It approves only the cards you ask for. A countdown names them first, and you
  can cancel it before anything is approved. With
  [Bypass all permissions](/guide/security-model#the-orchestrator-s-bypass-all-permissions) on, there is
  no countdown.
- Blocked cards wait for their blockers to reach a done column. Cards with a higher Priority go first.
- Each agent starts in its own worktree, in the project's default mode but never looser than Auto and
  never in Bypass. It still asks you for permissions and questions; it cannot start agents itself.
- It respects your plan: no start without a free slot (Max running), while your plan is rate-limited
  (and for two minutes after the reset), or while plan usage is at or above the ceiling; at most one
  start a minute, a daily number of starts per board, and none while too many Autopilot agents wait
  for your review. Set these in **Settings › Agents › Autopilot**.
- Agents start with the model Spawn would pick for the project. To give unattended work another one,
  open **Settings › Projects**, your project, **Autopilot** (or the **Build** step of the Autopilot page) and
  choose a preset or one model for Claude Code, and a model for Codex and Antigravity. It applies to the
  agents Autopilot starts from then on; Spawn, triage and the reviewer keep their own settings.
- Agents get the tools of every extension that is on for the project. To allow only some, choose
  **Only these** under **Extensions Autopilot's agents may use**, in the same two places, and untick the
  rest; with none ticked they get no extension tools. An extension you add later stays out until you tick
  it. Running agents keep what they started with, and custom MCP servers are not covered.
- The board says what comes next or why it holds back; the status bar shows Autopilot with **Pause**.
- The switch is kept on this computer only, never in the board's file or the repository, and works
  only for trusted projects. The first time you switch a board on, oIDE explains what will happen and
  asks. Autopilot runs only while oIDE is open.

### Set up Autopilot: the readiness checklist

Autopilot works best when the rest of the line is set too: checks that test the work, the review gate,
and (if you want it) pull requests that open and merge on their own. **Ready: 7 of 9** next to the switch
opens the board's **Autopilot readiness** panel, which lists each station in order with what is missing
and one action that fixes it:

| Station | Ready when | Action |
| --- | --- | --- |
| Project | the project is trusted | Trust this project… |
| Board | the board has a Queue and a Done column | Set roles… |
| Cards | the cards in the queue have acceptance criteria | Open the first one |
| Checks | the project declares checks and you accepted them on this computer | Declare checks… / Accept |
| Gate | checks run when an agent submits (the line under it names the reviewer, if on) | Open Verify work before review |
| Human paths | always: counts the built-in, global and project paths that need a person | Edit… |
| Landing | pull requests open once work is Verified, with `gh` and a git remote | Turn on… |
| Merge | GitHub auto-merge is on and the base branch is protected | Turn on… |
| Accounts | an account Autopilot may use is signed in and its CLI is installed | Sign in / Install… / Choose… |
| Limits | always: the plan usage ceiling, starts per day and review limit | Edit… |

Landing, Merge and the reviewer are optional: off, they read "off: you merge by hand" and still count as
ready. The panel also opens when you switch Autopilot on while a station is missing, and from **Columns
and properties**. It switches nothing itself: each action opens the place you change it (Settings opens on
the right block; Back returns to the board with the panel still open), and the panel follows every change
at once.

## Project settings in `.oide/`

| File | What |
| --- | --- |
| `.oide/config.json` | Default mode, preset, and a `setup` command run in each new worktree (trusted projects only) |
| `.oide/permissions.json` | Allow / ask / deny rules |
| `.oide/techniques.json` | Project techniques |
| `.oide/extensions.json` | Extensions the team wants on, with version ranges |
| `.mcp.json` | Standard Claude Code MCP servers file, read by the CLI itself |

Commit these to share an agent setup with your team.

Internals: [agent-supervisor](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/agent-supervisor.md),
[cli-integration](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/cli-integration.md),
[subagents](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/subagents.md),
[mcp-server](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/mcp-server.md).
