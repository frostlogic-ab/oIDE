## [2026-12-23] build | Unit tests on main pass again

The release PR (#213) failed two unit tests on Ubuntu and Windows, both left behind by the change that shortened the
orchestrator's reads:

- `test/integration/agents-start-agents.test.ts` still read `AgentStarterService.list` as an array; it answers
  `{ agents, idle?, short? }` now.
- `tools/fake-claude/record.mjs` keeps a copy of the lookup subagent's definition for its recorder; it lacked
  `result_read`. `record.test.ts` holds the copy to `orchestratorAgents()`.

The macOS job had no result: no hosted runner took it. On a pull request that job is re-run by hand.

The unit test job may now take 45 minutes instead of 30: the Windows job had used 28 before its soak step, which was
skipped because the suite was red ([packaging](../pages/packaging.md#ci-and-release-workflows)).
