# First-run setup

Setup leads a new person through six steps they can each skip: How you work, Agents, Voice, Suggested settings, Vault, First
project. Decisions: [ADR 0070](../../adr/0070-first-run-setup.md). Design: the artifact "First-run setup wizard".
Related: [what's new](whats-new.md), [telemetry](telemetry.md), [protocol](protocol.md), [storage](storage.md).

**Built so far:** what setup remembers, its commands, the window's store and its telemetry events. The screens, the status bar
tab, Settings › Setup and the project's setup list follow on their own cards; nothing calls `claimOpen` yet.

## What is remembered

`SetupState` (`packages/protocol/src/setup.ts`), in the `ui_state` table under `setup`:

| Field | Meaning |
| --- | --- |
| `answers.subs` | Subscriptions they have: `claude`, `codex`, `antigravity`. Empty: they unticked them all |
| `answers.multi` | More than one Claude account |
| `answers.work` | `auto` (on their own, from a board), `many` (side by side), `one` (one at a time) |
| `answers.land` | How finished work should land (`LandingMode`); offered in each project, never set from here |
| `answers.care` | What matters more: `mistakes`, `balance`, `plan` |
| `voice` | `type` when they chose to type instead of talk |
| `visited` | Steps they have left once: `how`, `agents`, `voice`, `suggested`, `vault`, `project` |
| `origin` | `fresh` or `existing` profile |
| `opened` | Setup opened by itself. Opening it from Settings or the status bar does not count |
| `left` | They left setup, or oIDE quit while it was open |
| `tabShown` | Unfinished setup shows in the status bar. Starts true for `fresh`, false for `existing` |

An answer is absent until it is given. Answers only make suggestions: no setting changes with them. Whether a step is
**done** is not kept here. The screens read it from the real settings, CLIs, Vault and projects.

Reading is lenient: a value oIDE does not know is dropped and the rest stays. A record that is no JSON starts over.

## A new profile

`SetupService` (`apps/desktop/src/main/services/setup.ts`) is made in `core.ts` **before** `WhatsNewService`, which records its
version at once. The profile is `fresh` when `whats-new.last-version` is absent and `profileUsedBefore` is false (no project,
privacy question never shown or answered); What's new uses the same check. The origin is stored on that start and never
worked out again.

`setup.claimOpen` answers true once per profile, to the first window that asks on a fresh one, and records `opened`. When no
window asked in earlier runs and the profile is used by the next start, it answers false: that person already works with oIDE.

When oIDE starts and setup was opened but never left, `left` becomes true, so setup does not count as open.

## IPC

Handlers: `apps/desktop/src/main/handlers/setup.ts`, registered in `domain.ts` with the other handlers of desktop and web.

- `setup.get` → `SetupState`.
- `setup.update { answers?, voice?, visited?, left?, tabShown? }` → `SetupState`. Only what is given changes; `visited` adds
  steps; `voice: null` goes back to talking. `origin` and `opened` are refused.
- `setup.claimOpen` → boolean.
- Event `setup.changed` (`SetupState`), to every window, only when something changed.

The orchestrator may call `setup.get` and `setup.update` without a countdown, as they change no setting. `setup.claimOpen` is in
`ORCHESTRATOR_LEFT_OUT`.

## In the window

`apps/desktop/src/renderer/src/stores/setup.ts` (`useSetup`): `state` (null until main answered), `update`, `claimOpen`.
In `pnpm dev:web` the mock is an existing profile; `?setup=fresh` makes it a new one.

## Telemetry

The events are in `events/setup.ts` ([telemetry](telemetry.md#setup-eventssetupts)); the screens send them. Never an answer.

## Tests

`apps/desktop/src/main/services/setup.test.ts`: the real handlers, router and `ui_state` table, with oIDE started again on the same profile.
