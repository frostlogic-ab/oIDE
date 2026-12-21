## [2026-12-21] build | Main's CI green again: tests follow triage and the gate without a Test check

The release PR (#204) was red on every OS because main was: changes had landed while CI was cancelled.
21 unit tests and 1 e2e failed, from three causes:

- **Autopilot triage on by default (ADR 0057).** Dispatch tests that approve a card and expect a builder
  (integration `autopilot`, `autopilot-line`, `autopilot-fix-main`, `card-budget`, `warm-worktrees`, e2e
  `status-bar`) now turn `agents.autopilot.triage` off, as `e2e/autopilot-setup.ts` already did.
- **The Test check left `.oide/checks.json`.** `test/oide-own-checks.test.ts` now expects Typecheck, Lint and Wiki
  lint; [verification](../pages/verification.md) says so.
- **The MCP server now describes Autopilot** (triage_card, the orchestrator's guide and ui_open). The security test
  keeps its point: no MCP tool is named after Autopilot and none calls an `autopilot.*` command.
