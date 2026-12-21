## [2026-12-21] build | Orchestrator feature map, oide_guide and project_status

The orchestrator now composes each workflow from what oIDE can do and where the person is, never from fixed playbooks
([orchestrator](../pages/orchestrator.md#the-feature-map-and-project-status)):

- A feature map of 33 bundled markdown files (`apps/desktop/resources/orchestrator/features/`), one per capability, each
  answering the same six questions, plus worked examples (`examples.md`), read through the new MCP tool `oide_guide`,
  which also searches the user guide (`docs/site/guide/**`) ([mcp-server](../pages/mcp-server.md)).
- `project_status` reports one project's live state through the window's own commands. That includes each board's Autopilot
  readiness stations from the readiness panel's own `readinessStations`, which moved to `@oide/protocol`
  (`autopilot-readiness.ts`) so main runs the same function ([autopilot](../pages/autopilot.md)).
- The contract's new "How you plan" rules: propose first, the lightest workflow, build on what exists, re-plan, answer
  questions plainly, guide don't lecture.
- Consistency tests fail on a renamed command, a lost tool, an unknown station, screen or guide page, or a `Commands`
  area or registered screen with no feature file.
- A manual eval of 12 requests on the real CLI. Its results are in the page. One failure (a long answer with a fact the
  state did not give) led to the `answerQuestions` rule and a project-level `checks` field.
