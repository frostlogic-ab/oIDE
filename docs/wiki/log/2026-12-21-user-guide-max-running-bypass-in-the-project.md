## [2026-12-21] lint | User guide: Max running, Bypass in the project folder, language servers

Brought stale sentences in the user guide (`docs/site/guide`, which the orchestrator's guide search answers from)
in line with CLAUDE.md, the ADRs and the code:

- getting-started.md: Codex and Antigravity agents count toward the same Max running, one limit for the whole
  computer across every account and CLI (ADR 0024 amendment 2026-12-10), not a limit per sign-in.
- agents-and-permissions.md, screens/spawn.md, security-model.md, worktrees-and-review.md: Bypass works for Claude
  Code agents in a worktree or the project folder when Allow Bypass is on (ADR 0043), never for agents started by
  agents, Autopilot, schedules, reviewers or board planners.
- screens/files.md: language servers exist (ADRs 0019, 0020); the guide now lists what they add, which ship with
  oIDE and the trusted-project rule, instead of "no language servers yet".

The extension author docs (`docs/site/extensions/`) still say `languages` contributions are not started (ADR 0008,
superseded by 0019); filed as a separate card.
