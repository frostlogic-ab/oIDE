# ADR 0029: Unpackaged runs use their own profile

- Status: accepted
- Date: 2026-11-30
- Changes: the last consequence of [ADR 0019](0019-multiple-windows-one-profile.md) (a dev build
  started while the installed oIDE runs opens a window in the installed app)

## Context
Electron names the userData folder after `productName`, so `pnpm dev`, `electron .` and the installed
app all used the same profile (`%APPDATA%\oIDE`, `~/Library/Application Support/oIDE`,
`~/.config/oIDE`). The single-instance lock is per profile (ADR 0019). With the installed oIDE
running, `pnpm dev` asked it for another window and exited, so the code in the worktree never ran.
oIDE's own developers run it all day to drive the agents that work on oIDE, so this was the normal
case, not an edge case. Setting `OIDE_USER_DATA` worked around it, but nobody knew to.

## Decision
- Unpackaged runs default to their own profile, `<appData>/oIDE Dev` (`apps/desktop/src/main/profile.ts`).
  It is set before the single-instance lock, so a dev build and the installed app each hold their
  own lock and run side by side. Two `pnpm dev` runs still share the dev profile: the second opens a
  window in the first.
- `OIDE_USER_DATA` still wins over both defaults (e2e, portable setups, or pointing a dev build at
  another profile on purpose).
- Installed builds are unchanged.

## Consequences
- A dev build starts with an empty profile: projects, settings and agents of the installed app are
  not there. Add projects again, or set `OIDE_USER_DATA` to share a profile (and then the dev build
  hands off to the installed app again while that runs).
- A dev build can no longer touch the installed app's database, agents or worktrees, so a schema
  migration in a branch cannot break the profile the developer works in.
- The Windows taskbar identity was already separate (`DEV_APP_USER_MODEL_ID`); telemetry already
  marks dev runs with hostname `oide-dev`. No new telemetry event: this changes nothing a user of the
  installed app sees.
