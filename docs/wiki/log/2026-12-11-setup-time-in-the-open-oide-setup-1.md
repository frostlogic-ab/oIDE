## [2026-12-11] build | Setup time in the open: OIDE_SETUP=1 and timed agent setups

Nobody could see how long an agent's setup took, and a project's install scripts could not tell oIDE ran them.

- Every setup command oIDE runs gets `OIDE_SETUP=1` (`SETUP_ENV`, `default-setup.ts`): agent setups, and the base-check
  and landing worktrees' setups beside `OIDE_CHECK_RUN=1`. Gate batches and pre-warming, built in parallel, pass the
  same constant when they run a setup. A project can skip optional heavy steps with it
  ([agent-supervisor › Setup](../pages/agent-supervisor.md#lifecycle-and-queue)).
- Each agent setup is timed with how its worktree got there (`fresh | reused | prewarmed`). The median of a project's
  last 5 successful ones is kept in `setup:typical:<projectId>` (`setup-times.ts`) and answered by `checks.forProject`
  as `setupTypical`. The readiness panel's Checks station says "Setup takes about 6 min per agent" and suggests
  warm worktrees when the setup is slow and they are off (`warm`: the project's pool size, `worktreePoolOf`, above 0; a
  reused worktree's setup is timed as `reused`) ([autopilot › Setup: readiness](../pages/autopilot.md#setup-readiness)).
- A `setup` flow event (migration 13) feeds Usage › Flow's **Setup time per week** ([screen-usage](../pages/screen-usage.md)).
- Telemetry: `agent_setup { ms (bucket), how, outcome }`, once per setup that ran a command ([telemetry](../pages/telemetry.md)).
