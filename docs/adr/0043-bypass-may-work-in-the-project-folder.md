# ADR 0043: Bypass may work in the project folder

- Status: accepted
- Date: 2026-12-03
- Departs from: the build brief's "Work in" options ("Project folder directly. Allowed, but only one
  agent at a time may hold the main checkout, and Bypass mode is refused there") and its security
  rule "Bypass mode. … always runs in a worktree; refused in the project folder". The CLAUDE.md
  security rule changes with it.

## Context
Bypass was allowed only in a worktree. The reasoning: an agent that never asks before running a
command should not edit the user's own checkout. In practice the user who turns on Settings ›
Claude Code › Allow Bypass permissions has already decided to let agents run unattended, and some
work only makes sense in the checkout itself (a dev server that is already running, local untracked
files, a project that is not a git repository worth worktreeing). Spawn showed "Project folder
directly (not with Bypass)" greyed out, and Focus refused to switch a project-folder agent into
Bypass, with no way around it but a worktree.

## Decision
When Settings › Claude Code › Allow Bypass permissions is on, a Claude Code agent may run in Bypass
in the project folder too, both when it is spawned and when its mode is switched while it runs.
Main (`AgentsService.spawn`, the worktree provider), the supervisor (`spawn`, `applyMode`) and
`buildLaunch` no longer refuse the combination; `--allow-dangerously-skip-permissions` is passed to
every Claude Code agent when Allow Bypass is on, so a project-folder agent can switch into Bypass live.

Everything else stays:

- Allow Bypass is still off by default, and Bypass is refused when it is off.
- Only one agent at a time holds the project folder.
- Agents started by agents, Autopilot and scheduled agents, reviewers and board planning agents never
  run in Bypass. Antigravity and Codex agents never work in the project folder.
- Spawn keeps its red Bypass warning, and adds that the agent edits your checkout directly when the
  project folder is picked.

## Consequences
- A Bypass agent in the project folder can change or delete files in the user's checkout, including
  uncommitted work, without asking. The Allow Bypass toggle and the Spawn warning say so.
- The overlap detector and review flow do not apply to project-folder work (unchanged for other modes).
