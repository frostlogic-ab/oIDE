# Verification: measured checks

oIDE runs the project's own check commands (typecheck, lint, test, build) on an agent's work and
shows what happened. Decision: [ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md).
Where it shows: [Review](screen-review.md#checks-oide-ran) (summary panel and the Wall tile), edited in
[Settings](screen-settings.md) (Projects › Checks, Agents switch). Security:
[security](security.md#measured-checks). Telemetry: `checks_run` in [telemetry](telemetry.md).

## The gate (the plan)

The verification gate is a sequence of cards: check, review, send back, until Verified. Only the
first card, **measured checks**, exists. "Checks the agent ran" is still the agent's claim
(`submit_for_review`); "Checks oIDE ran" is what oIDE measured.

## What a project declares

`<repo>/.oide/checks.json`, one of the `.oide/` files ([storage](storage.md)):

```json
{ "version": 1, "checks": [
  { "id": "typecheck", "name": "Typecheck", "command": "pnpm typecheck", "timeoutSec": 900 }
] }
```

- `ProjectChecks` in `packages/protocol/src/settings.ts`, registered in `OIDE_FILES`
  (`packages/store/src/oide-files.ts`); JSON Schema `packages/protocol/schemas/oide-checks.schema.json`.
- At most 20 checks. `id`: letters, digits, `-`, `_`, unique. `command`: one line, 1 to 2000
  characters. `timeoutSec`: default 900, at most 3600.
- A file of its own, not a field of `config.json`: an older build strips unknown fields when it
  rewrites a file and would delete the list.

## Where commands come from, and who accepts them

- From the project's **main checkout** (`SettingsService.forProject(projectPath, { trusted })` →
  `checks`), never the copy in the agent's worktree, which the agent can edit. Same as `.oide/setup`.
  Untrusted projects have no checks.
- **Accepted by a person, on this machine.** oIDE keeps a sha256 of the accepted list (canonical JSON
  of `id`, `name`, `command`, `timeoutSec`, in order) per project in its database (`ui_state` key
  `checks:accepted:<projectId>`). Checks run only while the current list's hash equals it. A new or
  changed file (a pull, a merged PR) shows "This project's checks changed" in Review and Settings,
  with the commands and **Accept** (`checks.accept { projectId, hash }`). Saving from Settings ›
  Projects › Checks writes the file (trusted projects only) and accepts it. Either way the person
  confirms in a native dialog in main that lists the commands (skipped when saving an unchanged
  or empty list).

## The runner (`ChecksService`, `apps/desktop/src/main/services/checks.ts`)

`run(agentId, 'submit' | 'manual')` refuses unless:

- the agent has its own existing worktree (not the project folder, not an artifact agent);
- the project is trusted, the list is accepted and not empty;
- the agent is not working (starting, running, needs permission).

Then:

- Checks run one after another in the worktree through `runShellCommand` from `@oide/git`
  (`cmd.exe /d /s /c` on Windows, `/bin/sh -c` elsewhere). Every check runs even after one failed.
- Per check: `passed` (exit 0), `failed` (exit code shown), `timed-out` (the whole process tree is
  killed; `taskkill /T /F` on Windows), `cancelled`; the duration; the last 64 KB of output with ANSI
  codes stripped.
- Output goes to `<userData>/check-output/<agentId>/<checkId>.log`, read on demand
  (`checks.output { agentId, checkId }` → `{ text, truncated }`), rendered as plain text only, deleted
  when the agent is removed. Never in telemetry or logs.
- One run per agent, at most 2 runs at once in the app; the rest wait in state `queued`.
- A run is cancelled when the agent starts working again (gets a message), is stopped, archived or
  removed, and on quit.
- On submit: with `agents.verification.checks` on (default; Settings › Agents), a run (trigger
  `submit`) starts as soon as the agent stops working on the turn where it called `submit_for_review`.

## Result and fingerprint

- `AgentSummary.checksRun = { state: queued|running|done|cancelled, trigger: submit|manual,
  fingerprint?, startedAt, finishedAt?, checks: [{ id, name, status: pending|running|passed|failed|
  timed-out|cancelled, exitCode?, durationMs? }] }`, set through `Supervisor.setChecksRun`.
- `fingerprint` is `worktreeFingerprint` ([git-worktrees](git-worktrees.md#worktree-fingerprint)),
  taken **after** the run so files the checks write do not count. Review shows "Changed since these
  checks ran" when the current fingerprint differs (`checks.changed { agentId }` → `{ changed }`).
  Other gate cards reuse the helper.

## IPC (all Zod-validated in main)

`checks.forProject { projectId }` → `{ checks, trusted, accepted, hash, exists, errors }`,
`checks.accept { projectId, hash }`, `checks.save { projectId, checks }`, `checks.run { agentId }`,
`checks.cancel { agentId }`, `checks.output { agentId, checkId }`, `checks.changed { agentId }`.

## Out of scope (later gate cards)

- Sending failures back to the agent, a fix loop, a reviewer agent and a Verified state: "Verification
  gate: check, review, send back, until Verified".
- Checks for agents in the project folder, artifact agents, or untrusted projects.
- Changing `.oide/setup`: it still runs from a trusted project's main checkout without a per-machine
  acceptance (see [security](security.md#measured-checks)).
