# Schedules

A schedule is a saved Spawn plus a time rule. While oIDE is open, main starts an ordinary agent from the
saved spec at the rule's times: bump dependencies every Monday, fix one lint rule a night, run the wiki
lint weekly. It is the local counterpart of the vendors' cloud schedules: the run is an oIDE agent in a
worktree, on the user's own CLI and plan, with oIDE's review, [gate](verification.md#the-verification-gate)
and pull request flow. Decision: [ADR 0039, amendment "Schedules"](../../adr/0039-autopilot-dispatch.md#amendment-2026-12-01-schedules-unattended-starts-by-time).
It shares [Autopilot](autopilot.md)'s governor.

Code: `packages/protocol/src/schedules.ts` (schemas, `nextRunAfter`, `describeRule`, texts),
`packages/store/src/repos/schedules.ts` (`SchedulesRepo`, migration 7), `apps/desktop/src/main/services/schedules.ts`
(`ScheduleService`), `services/governor.ts` (`AccountGovernor`, shared with Autopilot), IPC handlers
`main/handlers/schedules.ts`, renderer `stores/schedules.ts`, `components/ScheduleDialog.tsx`,
`screens/Settings/SchedulesBlock.tsx`.

## What a schedule holds

- **The spec** (`ScheduleSpec`, a pick of `AgentSpec`): project, title, goal, context chips, agent CLI,
  account, model strategy, custom model, techniques, extensions (`extensionsOnly` too: saved with every one
  unticked, its agents get none), mode. **Never Bypass**: the schema
  refuses it when saved, and the service checks again when it runs. Every run works in its own new
  worktree from main, one attempt, no attachments.
- **The rule** (`ScheduleRule`): `daily` at HH:MM, `weekdays` (chosen days, `Date.getDay()` numbers) at
  HH:MM, or `hours` every N hours (1 to 168), counted from `anchorAt` (when it was saved with that rule or
  switched on). Local time. No cron syntax.
- **State**: `enabled`, `nextRunAt` (unset while off), `lastRun { at, outcome, agentId?, manual?, hold?, detail? }`.

Local to this machine (oIDE's database, [storage](storage.md)), never read from a repository or
`.oide/`. Trusted projects only. A removed project takes its schedules with it.

## Next-run maths

`nextRunAfter(rule, after, anchorAt)`: the first due time strictly after `after`. Month and year ends roll
over through `Date`. On a daylight-saving day a time that does not exist (spring) runs at the time the
clock jumps to; a time that exists twice (autumn) runs once, at its first occurrence. Every-N-hours
counts elapsed hours from the anchor, so DST does not shift it.

## When a run starts, or is skipped

`ScheduleService` keeps **one timer** for the soonest due schedule, re-armed after every run and every
change, and never longer than a minute (`SCHEDULE_TICK_MS`), so a clock change is seen even without an
OS event. At a due time, in order:

| Outcome | When |
| --- | --- |
| `missed` | the time was not seen when it came: oIDE was closed (anything before the launch), the computer asleep (`powerMonitor` suspend / resume), the wall clock jumped (it moved more than a minute unlike the monotonic clock), or the time is more than 2 minutes past (`SCHEDULE_LATE_MS`). A held run that sleeps or jumps past is missed too. The latest time passed is recorded; the schedule waits for its next time. **Never caught up.** A timer that fires after a suspend with no resume counts as awake. |
| `failed` | the project is not open or not trusted, the mode is Bypass, or the spawn threw (`detail`). Not retried. |
| `live` | the previous run's agent is still on the Wall and not done or stopped (working, or waiting for the person: Ready for review, a question, an error); the run records that agent's id, so the list links to it. |
| held (`holding`) | the governor holds it ([below](#the-governor)); looked at again on agent and plan-usage events and at most once a minute. |
| `limits` | still held 30 minutes after its time (`SCHEDULE_GRACE_MS`): skipped with the reason (`hold`). A skipped run stays skipped. |
| `started` | the agent started (`agentId`). |

**One time, one start.** For a timed run the next time and `lastRun` are written *before* the spawn, so a
crash or a quit cannot start the same time twice. If the clock is set back, the next time is recomputed
from now but never before the last run's time.

The start is `AgentsService.spawn({ ...spec, workIn: 'worktree-from-main', attempts: 1, schedule: id }, { schedule: true })`.
`AgentSpec.schedule` is main-only: refused from Spawn, from agents and from anything but
`ScheduleService`; that path refuses untrusted projects, Bypass, attempts, attachments, artifact folders
and the project folder. A scheduled agent cannot call `agents_start` (`AgentStarterService.canStart`, the
launch contract in `args.ts` and `acp/launch.ts`). In a mode that asks, it still waits for the person.

## The governor

The account lines live in `services/governor.ts` (`AccountGovernor.check(account, provider, now)`), one
instance in main shared with [Autopilot](autopilot.md#the-governor-hard-rule-6), so a rate limit one saw
holds the other: `rate_limited` (a reset ahead, or less than two minutes after it, or an agent on the
account rate-limited), `signed_out`, `usage_ceiling` (`agents.autopilot.usageCeiling`), `no_slot` (no free
slot under Max running, or an agent queued on the account). The account is the schedule's own
(`accountKeyOf(spec)`): the CLI and account saved with it (Spawn's default when it was made), never
Autopilot's [account pool](autopilot.md#which-account-a-start-uses). Autopilot's pace, daily cap and review limit
are Autopilot's only.

## Run now

`schedules.runNow` passes the same checks (trusted, never Bypass, no live run, the governor) and records
the run with `manual: true`; the next time does not move. Held: `conflict` with the reason, nothing
recorded. A live previous run: `conflict`.

## Switching on

`schedules.save` (with `enabled`, default on) and `schedules.setEnabled { enabled: true }` need an open,
trusted project. The first schedule switched on, on this machine, asks in a native dialog
(`confirmNative`): it starts agents on the plan, unattended, in the chosen mode (never Bypass); the
limits; that it runs only while oIDE is open and missed times are skipped. Declined: `forbidden`, nothing
saved. The yes is kept in `ui_state` (`schedules:confirmed`). Switching on (or changing the rule) counts
the next time from now.

## IPC

`schedules.list` → `ScheduleView[]` (a schedule plus `holding?`), `schedules.save { id?, spec, rule, enabled }`,
`schedules.delete { id }`, `schedules.setEnabled { id, enabled }`, `schedules.runNow { id }` → `{ agentId }`,
event `schedules.changed` (the whole list). Errors: `forbidden` (untrusted, Bypass, declined),
`invalid_input`, `not_found`, `conflict`. No MCP tool, extension API or file reaches these
([security](security.md#autopilot)).

## UI

- **Spawn** ([screen-spawn](screen-spawn.md)): **Save as schedule…** next to Spawn checks the form as
  Spawn would (and refuses Bypass, attachments, parallel attempts and any Work in but a new worktree from main; Ctrl+Enter in the dialog never spawns), then opens the rule dialog.
- **Rule dialog** (`ScheduleDialog`): Daily / On chosen days / Every N hours, the time (local) or N, the
  rule in words with the next time ("Weekdays at 02:00 · next Tomorrow, 02:00"), and that it runs only
  while oIDE is open (web mode on a server for always-on, [web-mode](web-mode.md)). From Settings it
  also edits the goal and the mode (no Bypass). On a phone: [screen-spawn](screen-spawn.md#on-a-phone).
- **Settings › Agents › Schedules** ([screen-settings](screen-settings.md)): each schedule with its
  project, the goal's first line, the rule in words, next run (and "waiting: …" while held), last run
  ("Missed …", "Skipped: …", "Started") with a link to its agent, an on/off switch, Run now, Edit, Delete.
- **Wall tile**: a "Started by schedule" badge; **Focus header**: "Started by schedule".

## Telemetry

`schedule_saved { rule: daily | weekdays | hours }`, `schedule_run { outcome: started | skipped_missed |
skipped_live | skipped_limits | failed, manual }`. Never goals, projects or times ([telemetry](telemetry.md)).

## Tests

`apps/desktop/src/main/services/schedules.test.ts` (fake wall and monotonic clocks and timers: next-run
maths for weekdays, month and year ends and this machine's DST changes; daily at 02:00; missed at launch;
live; limits and the 30 minute window; sleep and wake; an unreported sleep; the clock set back; the first
switch-on; Run now; a failed start), `packages/store/test/schedules.test.ts` (migration, repo, cascade),
`test/integration/schedules.test.ts` (Run now and the timed run start fake-claude agents with the saved
spec), `test/security/schedules.test.ts` (no MCP or extension path, no repo file, the mark, trust),
`Settings/SchedulesBlock.test.tsx`, `Spawn.test.tsx`.
