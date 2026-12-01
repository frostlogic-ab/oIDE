# ADR 0033: Measured checks: commands from the project's checkout, accepted by a person

- Status: accepted
- Date: 2026-12-01
- Changes: adds a way for oIDE itself to run a project's check commands (typecheck, lint, test,
  build) on an agent's work and show the result in Review and on the Wall. Until now a check was
  only something the agent said it had run (`submit_for_review`'s `checks`). The build brief has no
  such feature; nothing in it is changed.

## Context
Review showed "Checks the agent ran", which is the agent's own claim. A person reviewing a diff
could not tell whether the tests really passed. The next gate cards (send failures back to the
agent, a reviewer, a Verified state; see [verification](../wiki/pages/verification.md)) need a
result that oIDE measured, not one the agent reported.

Running a project's commands is a security question. The commands come from a repository, and an
agent can edit anything in its worktree, including a copy of the file that lists them. If oIDE ran
whatever the worktree said, an agent (or a cloned repo) could pick the command that oIDE runs on the
person's machine, outside the agent's permission prompts.

## Decision
- **A new file, `<repo>/.oide/checks.json`.** `{ "version": 1, "checks": [{ "id", "name",
  "command", "timeoutSec" }] }`. At most 20 checks; `id` is a plain word (letters, digits, `-`, `_`)
  and unique; `command` is one line of 1 to 2000 characters; `timeoutSec` defaults to 900, at most
  3600. Schema `ProjectChecks` (`@oide/protocol`), read and written through `OIDE_FILES`
  (`packages/store/src/oide-files.ts`), JSON Schema `oide-checks.schema.json`. It is its own file and
  not a field of `config.json` because an older oIDE strips fields it does not know when it
  rewrites a file, which would silently delete the list.
- **Commands come from the project's main checkout, never from the worktree.** `ChecksService`
  asks `SettingsService.forProject(projectPath, { trusted })` for `checks`, as `.oide/setup` does.
  The copy in an agent's worktree is never read, so an agent cannot change what runs. An untrusted
  project has no checks.
- **A person accepts the list on this machine.** oIDE keeps the sha256 of the accepted list (the
  canonical JSON of `id`, `name`, `command`, `timeoutSec`, in order) per project in its local
  database (`ui_state`, key `checks:accepted:<projectId>`). Checks run only while the current
  list's hash equals the accepted one. A file that is new or changed (a pull, a merged PR) shows
  "This project's checks changed" in Review and Settings, with the commands and an Accept button.
  Saving the list from Settings › Projects › Checks writes the file (trusted projects only) and
  accepts it, because the person just wrote it. Both steps end in a native confirmation in main
  that lists the commands (`checks.accept`, and `checks.save` when the list differs from the
  accepted one), the same pattern as the CLI path and extra flags: a renderer alone cannot accept
  commands that then run unattended.
- **Where and how they run.** `ChecksService.run(agentId, 'submit' | 'manual')` refuses unless the
  agent has its own existing worktree (not the project folder, not an artifact agent), the project is
  trusted, the list is accepted and not empty, and the agent is not working (starting, running,
  needs permission). The checks run one after another in the worktree through `runShellCommand`
  (`@oide/git`: `cmd.exe /d /s /c` on Windows, `/bin/sh -c` elsewhere); every check runs even after
  one failed. Each ends `passed`, `failed` (exit code kept), `timed-out` (the whole process tree is
  killed, `taskkill /T /F` on Windows) or `cancelled`. One run per agent, at most 2 runs at once in
  the app, the rest `queued`. A run is cancelled when the agent starts working again, is stopped,
  archived or removed, and on quit.
- **Output is untrusted text.** The last 64 KB of each check's output, ANSI codes stripped, is kept
  in `<userData>/check-output/<agentId>/<checkId>.log`, read on demand (`checks.output`), shown as
  plain text only, and deleted with the agent. It never goes into logs or telemetry.
- **A fingerprint says what was checked.** After the run, `worktreeFingerprint`
  (`packages/git/src/fingerprint.ts`) records a tree hash of the worktree: `git add -A` into a
  temporary index (`GIT_INDEX_FILE`, a copy of the real one), then `git write-tree`. The real index
  and files are untouched. It changes on uncommitted edits and new untracked files that are not
  ignored, and stays the same after committing identical content. Review compares the current
  fingerprint with the recorded one (`checks.changed`) and says "Changed since these checks ran". It
  is taken after the run so files the checks write do not count as a change.
- **Results.** `AgentSummary.checksRun` (`state`, `trigger`, `fingerprint`, times, one entry per
  check with status, exit code and duration), set through `Supervisor.setChecksRun`.
- **When.** By hand from Review (Run checks / Run again), and when the agent calls
  `submit_for_review`, as soon as it stops working on that turn, while Settings › Agents › "Run the
  project's checks when an agent submits" (`agents.verification.checks`, on by default) is on.
- **Not in this decision.** No fix loop, no reviewer, no Verified state: those are later gate cards.

## Consequences
- The person sees a measured pass or fail next to the agent's own claim, and whether the code has
  changed since.
- The first run in a project, and every run after the list changes, needs one click on Accept. The
  commands are shown before they run. This is a per-machine decision: the accepted hash is not in
  the repo, so a teammate's pull never accepts anything for you.
- A trusted project's checks run with the person's full rights, like a terminal. Trust plus
  acceptance is the whole gate; the agent's permission prompts do not apply to them.
- `.oide/setup` has the same exposure today (it runs from the main checkout of a trusted project
  with no per-machine acceptance). This decision does not change setup.
- An agent can still change what a check command calls (a `package.json` script, a `Makefile`) in
  its worktree: the command line is fixed, what it runs is the agent's work. That is the point of
  running it, and the person reviews that diff.
- Check output may contain secrets that a tool printed. It stays on this computer, in the userData
  folder, and is deleted with the agent.
- Telemetry: `checks_run` (`trigger`, `outcome`, `checks` as a count bucket) and the setting key
  `agents.verification.checks`; never names, commands or output.
