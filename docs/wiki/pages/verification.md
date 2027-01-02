# Verification: measured checks, reviewer agents and the gate

Three parts: [measured checks](#measured-checks), [reviewer agents](#reviewer-agents) and
[the verification gate](#the-verification-gate) that ties them together.

## Measured checks

oIDE runs the project's own check commands (typecheck, lint, test, build) on an agent's work and
shows what happened. Decision: [ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md).
Where it shows: [Review](screen-review.md#checks-oide-ran) (summary panel and the Wall tile), edited in
[Settings](screen-settings.md) (Projects › Checks, Agents switch). Security:
[security](security.md#measured-checks). Telemetry: `checks_run` in [telemetry](telemetry.md).

### The gate

The verification gate is a sequence: check, review, send back, until Verified. Its parts are
**measured checks** (below), **reviewer agents** ([further down](#reviewer-agents)) and the
[gate itself](#the-verification-gate). "Checks the agent ran" is still the agent's claim
(`submit_for_review`); "Checks oIDE ran" is what oIDE measured.

Some work never ends Verified whatever the checks and the reviewer say: diffs that touch
[paths that always need a person](human-paths.md) (`.oide/**` included, so an agent that rewrites
`.oide/checks.json` cannot pass its own checks) carry `AgentSummary.needsPerson`; the gate reads it
through `needsPerson(summary)` ([ADR 0035](../../adr/0035-paths-that-always-need-a-person.md)).

### What a project declares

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
- `relatedFiles` (optional, `ProjectCheckRelatedFiles`): `command`, one line with a `{files}` placeholder, run instead
  of the whole check with some changed files, space-separated (`"pnpm vitest related --run --passWithNoTests {files}"`):
  in a [delta round](#delta-rounds-after-a-review-send-back-or-a-conflict-round) the files changed since the checks
  last passed, on [the landing recheck](#the-landing-recheck-related-tests-only-relatedfiles) the files either side of
  the clean merge of main changed.
- `rerunFiles` (optional, `ProjectCheckRerunFiles`): how the gate's flaky rerun runs only the failing
  test files instead of the whole check ([below](#rerun-only-the-failing-test-files-rerunfiles)).
  `command`: one line with a `{files}` placeholder. `report`: the Vitest JSON or JUnit XML file the
  check's own `command` writes, a plain path relative to the worktree (letters, digits, `.`, `_`,
  `-`, `/`; no `..`, at most 300 characters). Keep it in a git-ignored folder: a new untracked file
  changes the worktree fingerprint, and the gate never reruns on changed work. Set it in
  [Settings › Projects › Checks](screen-settings.md#project-panels) (each row's collapsed "Rerun only the
  failing test files": Rerun command and Report file, checked by the same rules; clearing both removes it)
  or by hand. It is part of the list's hash, so a change is accepted again, and the accept dialog shows
  the rerun command under its check.

  ```json
  { "id": "test", "name": "Test", "command": "npx vitest run --reporter=default --reporter=json --outputFile.json=test-results/report.json",
    "rerunFiles": { "command": "npx vitest run {files}", "report": "test-results/report.json" } }
  ```
- A file of its own, not a field of `config.json`: an older build strips unknown fields when it
  rewrites a file and would delete the list.

### Where commands come from, and who accepts them

- From the project's **main checkout** (`SettingsService.forProject(projectPath, { trusted })` →
  `checks`), never the copy in the agent's worktree, which the agent can edit. Same as `.oide/setup`.
  Untrusted projects have no checks.
- **Else from the default branch's commit.** When the main checkout has no `.oide/checks.json` (main was
  merged on the host and not pulled yet, or the checkout is on another branch), the list is the one
  committed on the default branch: the local branch first, then `origin/<branch>`
  (`readFileOnDefaultBranch` in `packages/git/src/file-at-ref.ts`, by fully qualified ref so a tag or a
  branch an agent creates with the same name is never read; `git ls-tree` + `git cat-file`, a
  regular file of at most 1 MB, no checkout touched). `checks.forProject` then says `fromRef`, and
  Settings › Projects › Checks says where the list came from. So a branch made before the project
  declared its checks still has main's checks run on it. A branch that changes `.oide/checks.json`
  itself is never read; it needs a person ([human-paths](human-paths.md), `.oide/**` is built in).
- **Declared.** `checks.forProject` also says `declared`: a non-empty list, or a file that could not be
  read (in the main checkout, or on the default branch: git failing while it reads the default branch of
  a repository counts as unreadable, never as "no file"). The [gate](#the-verification-gate) never skips
  declared checks: when none ran the result is `checks-missing`, never Verified.
- **Accepted by a person, on this machine.** oIDE keeps a sha256 of the accepted list (canonical JSON
  of `id`, `name`, `command`, `timeoutSec`, `rerunFiles.command` and `.report` when set, and `relatedFiles.command` when set, in order; the
  accept dialog lists all three commands) per project in its database (`ui_state` key
  `checks:accepted:<projectId>`). Checks run only while the current list's hash equals it. A list
  that is not accepted shows a banner in Review and Settings: the first time (no list of the project was
  ever accepted here, `acceptedBefore: false`) "This project has checks. oIDE runs them on agents' work once
  you accept them.", and after a change (a pull, a merged PR) "This project's checks changed"
  ([the words for both](#first-time-or-changed)). Both come with the commands and **Accept** (`checks.accept { projectId, hash }`). Saving from Settings ›
  Projects › Checks writes the file (trusted projects only) and accepts it. Either way the person
  confirms in a native dialog in main that lists the commands (skipped when saving an unchanged
  or empty list). A no there is the error code `declined`, used for nothing else: every screen that asks (`useAcceptChecks`,
  Save checks) shows no error for it and can ask again, while an untrusted project (`forbidden`) or a list that changed
  meanwhile (`conflict`) shows "Couldn't accept the checks: …". The orchestrator reads the no as `forbidden`, with the same words.
  Turning on Merge into main asks the same question. Once accepted or saved, main sends
  `checks.listChanged { projectId }`, and every screen that shows the list (`useProjectChecks`) reads it again.

### oIDE's own checks (this repository)

oIDE gates its own agents. The repository declares three checks in `.oide/checks.json`:

| Check | Command | Timeout | Measured (2026-12-02, 32-thread Windows machine) |
|---|---|---|---|
| Typecheck | `pnpm typecheck` | 600 s | 3 s with the turbo cache, 44 s cold |
| Lint | `pnpm lint` | 600 s | 31 s alone, up to about 120 s next to two test runs |
| Wiki lint | `pnpm wiki:lint` | 120 s | 5 s |

- **No Test check (2026-12-21).** The unit suite left the gate: CI runs it on every pull request
  (Linux, Windows and macOS), so the gate stays quick. A Test check (`pnpm test:check`, 1200 s, with
  `rerunFiles` and `relatedFiles`) can come back the day the gate should run the suite again.
- Timeouts are about four times the slowest time measured under load.
- A new worktree has no `node_modules`, so `.oide/config.json` sets `setup` to
  `pnpm install --frozen-lockfile --prefer-offline` (about 50 s from a warm pnpm store). Without it
  every check would fail at once.
- When it had a Test check, it declared `rerunFiles` (`pnpm vitest run --maxWorkers=1 {files}` with the
  git-ignored report `test-results/oide-check-test.json`) and `relatedFiles`
  (`pnpm vitest related --run --passWithNoTests {files}`); `pnpm test:check` still writes that report.
- `test/oide-own-checks.test.ts` keeps both files valid and in step with the root `package.json`
  scripts: a bad file reads as "no checks" and would quietly turn the gate off.
- **Accept once per machine.** The list runs only after a person accepts it: Review (or Settings ›
  Projects › Checks) shows "This project has checks…" with **Accept**. Do this again whenever
  the file changes on `main` ("This project's checks changed").
- `.oide/**` is a built-in [path that always needs a person](human-paths.md), so a change to these
  files (including the one that added them) ends `needs-person` instead of landing by itself.
- **`package.json` and the checks.** The checks call root scripts (`pnpm test:check`, `pnpm typecheck`,
  ...), so a branch could weaken them through `package.json`. The [package.json rule](human-paths.md#the-packagejson-rule)
  ends `needs-person` when a change touches a script these commands reach (through other scripts,
  `pnpm -r`, and turbo's `dependsOn`: Typecheck reaches every package's `build`), a lifecycle script,
  a dependency or package-manager field, or a lockfile; Review names the rule ("changes the
  test:check script used by the Test check"). A new script no check reaches (`test:stress`,
  `adr:new`) goes through the gate as normal.
- Under load the suite can still fail in ways that are not the branch's fault. The gate waits for the
  machine before a run and retries failures that look like load instead of sending them back
  ([overloaded machine](#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)).

### The runner (`ChecksService`, `apps/desktop/src/main/services/checks.ts`)

`run(agentId, 'submit' | 'manual')` refuses unless:

- the agent has its own existing worktree (not the project folder, not an artifact agent);
- the project is trusted, the list is accepted and not empty;
- the agent is not working (starting, running, needs permission).

Then:

- Checks run one after another in the worktree through `runShellCommand` from `@oide/git`
  (`cmd.exe /d /s /c` on Windows, `/bin/sh -c` elsewhere). Every check runs even after one failed.
- Each command gets `OIDE_CHECK_RUN=1` in its environment, so a project's test runner can tell it
  shares the machine with working agents and maybe a second run (oIDE's own `vitest.config.ts` then
  uses a quarter of the CPUs; see [testing](testing.md#load-and-flakes)).
- Per check: `passed` (exit 0), `failed` (exit code shown), `timed-out` (the whole process tree is
  killed; `taskkill /T /F` on Windows), `cancelled`; the duration; the last 64 KB of output with ANSI
  codes stripped.
- Output goes to `<userData>/check-output/<agentId>/<checkId>.log`, read on demand
  (`checks.output { agentId, checkId }` → `{ text, truncated }`), rendered as plain text only, deleted
  when the agent is removed. Never in telemetry or logs.
- One run per agent, at most 2 runs at once in the app (1 while agents are busy); the rest wait in
  state `queued`. A run on submit also waits for the CPU
  ([overloaded machine](#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)).
- A run is cancelled when the agent starts working again (gets a message), is stopped, archived or
  removed, and on quit.
- A cancelled run whose commands have not ended yet (a [gate batch](#gate-batches) stopping first, a process tree
  being killed) still counts as the agent's run. A new `run` asked for meanwhile waits for it to end (and for any
  other one cancelled meanwhile) instead of being refused. One call waits per agent; a second is refused ("Checks
  are already running"), except the gate's (`submit` with `rerunFailed`), which takes the place of a person's Run
  checks or a plain run on submit that waits: the gate's verdict needs its own run. The plain run on submit no
  longer skips an agent whose only run is such a cancelled one (`checks.test.ts` › "a new run while a cancelled one
  still winds down").
- On submit: with `agents.verification.checks` on (default; Settings › Agents), a run (trigger
  `submit`) starts as soon as the agent stops working on the turn where it called `submit_for_review`.

### Dependencies before checks

oIDE reinstalls an agent worktree's dependencies before its checks when the lockfile changed since its setup ran.
An agent's worktree installs its dependencies once, when it is made ([agent setup](agent-supervisor.md)); a merge of
main (oIDE's own "Merge origin/main into …" or the agent's) can add a dependency and change `pnpm-lock.yaml`, and the
stale `node_modules` then fails the checks for nothing to do with the branch (TS2307 Cannot find module).

- When the agent's setup finishes, `agents.ts` records the key it installed for (`setupKeyAt(path, 'HEAD', …)`: the
  setup command and the committed lockfiles' blob ids) and whether it left a `node_modules`, in local state
  (`setup-record.ts`, `agentSetupKey:<agentId>`; it outlives a restart, deleted with the agent's run state).
- Each check run (`execute`, in its slot and after the usual machine wait) first reads the worktree's key now
  (`setupKeyOfWorktree`: the same format, the lockfiles in the working tree through `git hash-object`). When it differs
  from the record (or there is none, or it is for another folder), or the recorded `node_modules` is gone, the
  worktree setup (`.oide/setup`, else the lockfile install, with `OIDE_SETUP=1` and the 30 min setup timeout) runs
  before the checks, shown as the run's `setup` step ("Updating dependencies (lockfile changed)", its output through
  `checks.setupOutput`). Passed: the new key is recorded, the checks run. Failed, timed out or stopped: no check runs
  and the run ends `environment: 'setup'`, which the gate retries later like a run cut short by the machine and never
  sends to the builder.
- Nothing runs when the project needs no setup in that worktree (no `.oide/setup` and no lockfile, or
  `installDependencies: false`), when the key cannot be read, or in an untrusted project (no checks run there). The
  agent's own commands in its worktree are left alone. Tests: `checks-setup.test.ts` (a real worktree and merge).

### Flaky checks: one rerun before a send-back

A run the [verification gate](#the-verification-gate) starts (`ChecksService.run(id, 'submit',
{ rerunFailed })`, with `agents.verification.rerunFailedChecks` on, the default) runs the checks that
ended `failed` or `timed-out` **once more**, right away, before the run ends:

- Only those checks, one after another, in the same slot (still one run per agent, at most 2 in the app).
- Only on the same work: the worktree fingerprint is taken before the run and after it, and the rerun
  happens only when they match. When the fingerprint after the rerun differs, a pass on the rerun does
  not count: the check keeps its first failure.
- Pass on the rerun: the check ends `flaky`, which counts as passed (the run's outcome, the gate's
  `checks: passed`, "checks 2/2 (1 flaky)" on the board card). Nothing goes to the builder; the gate
  goes on to the reviewer.
- Fail again: the check ends with the rerun's result and goes back as a `check-failure`, as before.
- `ChecksRunCheck.firstTry = { status: failed|timed-out, exitCode?, durationMs? }` keeps how the first
  try ended; `status`, `exitCode` and `durationMs` are the rerun's. The first try's output moves to
  `check-<id>.first.log`, and `checks.output` returns it as `first`, so Review shows both.
- Manual Run checks / Run again and the run on submit outside the gate never rerun.
- A check with `rerunFiles` reruns only its failing test files when it can
  ([below](#rerun-only-the-failing-test-files-rerunfiles)); otherwise the whole check runs again.
- Each finished run with flaky checks writes a `checks_flaky` flow event (`value`: how many), so
  [Usage › Flow](screen-usage.md) shows flaky checks per week and per project; `checks_run` carries
  `flaky` (count bucket).

Why: one timeout under load used to cost a whole fix round (an agent turn that learns "not caused by
this branch") and could end the work as "Gate failed".

### Fix rounds: rerun only the checks that failed

When the builder submits again after a `check-failure` send-back (`fixing: checks`), the gate runs **only the checks
that failed** in that round (`ChecksService.run(id, 'submit', { rerunFailed, onlyFailed: { round } })`), with the usual
flaky rerun and `rerunFiles`. Lint and typecheck that passed a minute ago are not run again under load to confirm a
one-file fix; the full list still runs before anything lands ([local landing](#local-landing-a-merge-queue-for-verified-work)
runs the project's checks on the merged tree, and a PR's CI runs everything).

- **Carried.** A check that passed on its first try in the agent's last gate run keeps that result: its row is
  `passed` with `ChecksRunCheck.carried = { round, at }` (the gate round it passed in, 1 = the first submit's checks;
  when it finished) and that run's duration, and its output file stays. A check carried before keeps its first round.
  A `flaky` check (failed, then passed) is not carried: it runs again. Review shows "Passed in round N, not run again"
  beside the duration.
- **The whole list instead** when any of these holds: the setting is off; the last round was not a check failure (a
  fresh submit; a review send-back or conflicts with main are [delta rounds](#delta-rounds-after-a-review-send-back-or-a-conflict-round)
  instead); the agent fixes a failing main (`fixesMain`); or, decided by
  `ChecksService.carryOf` with `checks-carry.ts`: the agent's last run was not a finished gate run of its own work alone
  (a gate batch, a run that looked like the machine, a manual run, nothing since a restart), it ran another checks list
  (`checksHash` differs), or since the failed run `.oide/setup`, `.oide/checks.json` or a lockfile (any folder) changed
  in the worktree (`git diff-tree` between the two worktree fingerprints, which are tree ids), a merge commit landed on
  the branch (the agent merged its base), or the failed run's commit is no longer in the branch (a reset or a rebase).
  Git that cannot tell runs the whole list. A list that changes while the run waits drops the carry too.
- **Verified** still needs every check of the list to be passed, flaky or carried. A run with carried rows is never a
  whole-list answer: `CheckedTrees` stores none (`wholePass` refuses a `carried` row, and fix rounds run alone), so
  landing runs the full list on the merged tree before merging.
- **Gate batches.** A fix round that runs only some checks is never stacked into a whole-list gate batch: it runs alone
  (`alone: 'fix-round'`, no fast-checks-first step). One whose carry was dropped (the list changed) may be batched again.
- **Builder prompt.** `checkFailureText` tells the builder to rerun only what failed: oIDE reruns the failed checks after
  the submit, and the full list runs when the work lands.
- **Setting.** Settings › Agents › Verify work before review › "After a fix, rerun only the checks that failed"
  (`agents.verification.rerunOnlyFailed`, default on; disabled while checks are off). Off: every fix round runs the
  whole list, as before.
- **Telemetry.** `checks_run.carried` (count bucket): the checks a fix round did not run again; unset when every check ran.
- Code: `apps/desktop/src/main/services/checks-carry.ts` (`wholeListWhy`, `headOf`; the commit HEAD was on is kept per
  agent in memory when a gate run starts), `checks.ts` (`carryOf`, `rowsOf`), `verification.ts` (`runPass`). Tests:
  `checks-fix-round.test.ts` (real git, the real runner and gate), `verification.test.ts` › fix rounds.

#### Delta rounds: after a review send-back or a conflict round

A resubmit after a **review send-back** (`fixing: review`) or a **conflict round** (`fixing: conflicts`, from pre-flight
or Keep branches current) used to run the whole list again, about 7 minutes of Test each time, though the checks had
passed on the work just before. oIDE's own numbers (952 submits): 4% of submits after a conflict round and 3% after a
review send-back had a check failure sent back, against 12% for first submits, and most of those were stale
`node_modules` or known flaky tests. So the gate now asks for a delta round (`ChecksService.run(id, 'submit',
{ rerunFailed, delta: { round } })`) and `ChecksService.deltaOf` decides what runs:

- **When.** The agent's last gate run ended `done` with every check of this same list (`checksHash`) passed or flaky,
  alone or in a gate batch, and oIDE knows the commit HEAD was on then (kept in memory per agent when a gate run starts,
  when a batch passes and when a kept answer is reused, while the worktree is still on that tree; none after a restart).
  Never for a main fixer (`fixesMain`), a first submit, a check-failure round (that is a fix round, above), or with the
  setting off. A person's message clears the gate's round, so the next submit is a first submit again.
- **The delta** (`checks-carry.ts` › `deltaSince`, read-only git): the files changed since the checks passed, as far as
  this branch's own work goes: files its own commits touched since (first parent only), what was not committed then or
  is not now, and for each merge commit (main merged in, a conflict resolved) the files **both sides** changed since the
  merge base plus those whose merge result differs from every parent (`diff-tree -c`). Main's own changes that merged
  in cleanly are not part of it: main's checks ran on them, and landing runs the whole list on the merged tree.
- **Prose only** (Markdown anywhere, anything under `docs/`, `.oide/artifacts/`; `isDocFile`), or nothing changed: only
  the checks that read prose run (`readsDocs`: a wiki, docs, Markdown or spelling check, by its id, name and command;
  for oIDE, Wiki lint). The others keep their pass: `carried = { round, at, unaffected: true, on }` (`on` the short
  commit they passed on), and Review says "Passed on 1a2b3c4, not affected by this change". A flaky one runs again.
- **Code changed**: every check runs. One that declares `relatedFiles` (`{ "command": "… {files}" }` in
  `.oide/checks.json`, shared with the [landing recheck](#local-landing-a-merge-queue-for-verified-work)) and is not
  fast (typical duration over 60 s, or none yet) runs `relatedFiles.command` once with the changed code files (existing,
  plain paths, at most 200, the line at most 6000 characters; else in full). Its row has `related = { files, why:
  'delta' }`, Review says "Ran only on the N files changed since the checks last passed", and its output starts with the
  files. The others run in full (Typecheck, Lint, Build are cached and cheap).
- **The whole list** when `.oide/setup`, `.oide/checks.json`, a lockfile or a config file (`touchesConfig`:
  `package.json`, `tsconfig*.json`, `*.config.*`, workspace and tool rc files, any folder) differs anywhere between the
  two trees (main's changes included: a stale `node_modules` is the commonest false failure), the passing run's commit
  is no longer in the branch, an octopus merge, more than 200 commits or 1000 files, or git cannot tell.
- Like a fix round: it runs alone (`alone: 'delta-round'`), a list that changes while it waits drops it, a related or
  carried row is never a whole-list answer (`wholePass`), a related run's duration is not a typical-duration sample, and
  Verified still needs every row passed, flaky or carried.
- **Telemetry.** `checks_run.delta` (`prose` / `code`) and `checks_run.related_files` (count bucket).
- Code: `checks-carry.ts` (`deltaSince`, `touchesConfig`, `isDocFile`, `readsDocs`), `check-report.ts`
  (`relatedFilesOf`), `check-run.ts` (`runRelatedFiles`), `checks.ts` (`deltaOf`, `noteHead`), `verification.ts`
  (`runPass`). Tests: `checks-delta-round.test.ts` (real git, the real runner and gate: one `.ts` file runs Test on it
  only, a wiki-only fix runs Wiki lint only, a lockfile or config change runs everything, a conflict round runs Test on
  the conflicted file and what came after), `verification.test.ts` › fix rounds.

### Rerun only the failing test files (`rerunFiles`)

Rerunning a whole test suite costs as long as the first try (about 6 minutes for oIDE) under the same
load that made it fail. Builders kept proving flakes by hand instead ("these four files pass when run
alone"); the gate now does the same (`apps/desktop/src/main/services/check-report.ts`):

- Gate runs only (`rerunFailed`). Before the run, `ChecksService` deletes each check's `report`, so a
  report left by an earlier run never names this run's failures; one it cannot delete is not used.
- Right after a check with `rerunFiles` fails, oIDE reads its report: a plain file inside the worktree
  (no symlink, at most 32 MB), Vitest/Jest JSON (`testResults[].name` with `status: failed` or a failed
  assertion) or JUnit XML (a `<testcase>` with `<failure>`/`<error>` names its `file`, else
  `classname`; a `<testsuite>` counting failures or errors without one names its own `file`, else `name`).
- Each named file must be an existing file inside the worktree whose relative path is plain (letters,
  digits, `.`, `_`, `-`, `@`, `+`, `/`; not starting with `-`), because the path goes into a shell line.
  At most 10 files.
- The rerun runs `rerunFiles.command` once per file, `{files}` replaced by that path, **one at a time**,
  within the check's `timeoutSec` for all of them together. It stops at the first file that fails again.
  All pass: `flaky`. Any fail or time-out: the check ends with that result, as a whole-check rerun would.
- **Falls back to the whole-check rerun** when the report is missing, unreadable, in neither format,
  names no failing file (a failure outside the tests, such as Vitest's unhandled errors), more than 10,
  or any file that fails the checks above. A timed-out first try always reruns whole.
- `ChecksRunCheck.rerunFiles` lists the files (set while the rerun runs and after). Review shows "Failed,
  then its 3 failing files passed on their own" and the list ("Ran again on their own, one at a time"); the
  rerun's output heads each file's part with `[oIDE] Running failing file 1 of 3 again on its own: <path>`,
  and the first try's output is kept as before.
- `checks_run.file_reruns` counts the checks rerun this way (count bucket).
- **A slow check without it is flagged.** `checks.forProject` answers each listed check's typical passing
  duration (`typicalMs`, by id: the median of its last runs in `checks:typical:<projectId>`, known after 3;
  trusted projects only). A check over `FAST_CHECK_MS` (60 s, `@oide/protocol`) with no `rerunFiles` says
  "A flaky test reruns this whole check (about 5 min)" on its row in Settings › Projects › Checks, and the
  readiness panel's Checks station shows the same sentence, after the check's name, as its hint
  ([autopilot](autopilot.md#setup-readiness)). A quick check, one not timed yet, or one with `rerunFiles`
  shows none. Before the editor had fields for it, a row added again in Settings dropped `rerunFiles` with
  no word; this hint is how a missing one shows now.

### Overloaded machine: capacity before a run, retries, and the line alarm

As more agents submitted, the gate's own check runs overloaded the machine: failures grew from round
to round (17, 55, then 75 on one card), Vitest worker startup rose from 2.4 s to 6.4 s, a suite that
passes took 398 s, and a cancelled run counted as a failed round. The one rerun of
[flaky checks](#flaky-checks-one-rerun-before-a-send-back) ran right away under the same load. Load is
not the builder's fault, so the gate no longer treats it as one.

**Capacity before a run** (`ChecksService`, `apps/desktop/src/main/services/checks.ts`):

- A run on submit (the gate's, and the run on submit outside it) starts only while the CPU is under
  85 % (`CPU_THRESHOLD`; `cpuLoadSampler` in `machine-load.ts` compares `os.cpus()` time counters,
  since `os.loadavg()` is always 0 on Windows), and two such runs start at least one look (5 s) apart,
  so the second sees the load the first added. A sample window longer than 15 s would average a quiet
  spell with the last busy seconds, so the sampler starts a fresh window instead and the run waits one
  more look.
- While 2 or more agents work on a turn (`BUSY_AGENTS`: status running or starting), only **one** run
  goes at a time instead of 2. A [landing batch's](#landing-batches) check takes one of these slots too (`takeSlot`).
  [Who gets a free slot](#slot-order): landing batches, then gate batches, then single runs; projects take turns.
- A run held by either waits in `queued` with `ChecksRun.waiting: 'machine'`; the Wall tile says
  "Checks waiting for the machine" (or "Checks: waiting for the machine" in the gate's steps). It is
  looked at again every 5 s and waits for the CPU at most 15 min (`MAX_MACHINE_WAIT_MS`); then only the
  slot limit holds it, so a machine that never quiets down cannot starve the gate.
- Manual runs (a person's click) wait for a slot, not for the CPU.
- While any run waits, the same look reads its project's checks list again, so a change reaches it
  ([A changed list reaches waiting work](#a-changed-list-reaches-waiting-work)).
- `ChecksRun.waitedMs` and `checks_run.waited_ms` say how long the run waited.

**Classify the failure** (`check-failures.ts`, after every finished run). A failed run is
`ChecksRun.environment` when no failed check's output shows a code failure (an `AssertionError`,
`expected … to be …`, `expect(received)`, a TypeScript `error TS…`, ESLint "N problems (N errors",
`SyntaxError`, `ReferenceError`, a `TypeError`) and one of these holds:

- `timeout`: a check hit its own `timeoutSec`;
- `slow`: a failed check (or its first try) took more than **2×** its typical duration **and** at least
  30 s more (`SLOW_MIN_EXCESS_MS`: a 0.7 s check that takes 1.5 s is jitter, not load). The typical
  duration is the median of the check's last 5 whole passes (at least 3), kept per project in local
  state (`checks:typical:<projectId>`); a flaky pass or a rerun by files does not count;
- `load-errors`: every failed check's output shows a load symptom: a test or hook timeout, `EPERM`,
  `EBUSY`, `ETIMEDOUT`, or a test worker that failed to start.

A real assertion failure is never `environment`, however busy the machine: it goes back as before.
`checks_run.outcome` is `environment` for such a run.

**Only the failing part of the output counts** (`failureOutput`). When the test runner printed its own
failure report (Vitest's `⎯⎯ Failed Tests N ⎯⎯`, `Failed Suites N`, `Unhandled Errors` or
`Source Errors` banner, Jest's "Summary of all failing tests"), code failures and load symptoms are looked
for from there to the end of the output only. What passing tests printed before it (an expected
`TypeError: boom` in a log, a validation message that says "expected number to be >0") no longer turns a
run whose only failure is a test timeout into a code failure. Output without such a report (lint,
typecheck, another runner) is read whole, as before. The same rule holds for the base comparison and the
fixer card's excerpt below.

**Retry later, never a round** (`VerificationService`). A gate run that was cancelled while the gate
still held it (the agent started working again, a quit) or that is `environment` is run again **later**:
as soon as the machine is quiet, at the latest after 2, then 5, then 15 min (`ENV_RETRY_DELAYS_MS`, at
most 3 times). Quiet: the CPU (the sampler ChecksService reads, `VerificationOptions.machine`, looked at
every `MACHINE_POLL_MS`) has stayed under `CPU_THRESHOLD` for `QUIET_RETRY_MS` (30 s) in a row; a busy
look, a load not known yet or a sampler that throws starts that time again. So a retry never runs sooner
than 30 s after the failed run ended, and on a machine that stays busy it waits the full delay as before.
Meanwhile the verification stays `checking` with `retry: { attempt, at }` (`at` the latest time) and a
reason ("The checks hit their timeout, which looks like the machine, not the code. oIDE runs them again
when the machine is quiet, within 2 min; nothing was sent to the agent."); the Wall badge says "Checks
retry later" and the steps "retry when the machine is quiet, within 2 min". Nothing goes to the builder
and the round does not change. A retry that fails in the code goes back as usual; a 4th failure that
looks like the machine is handed over (`failed`, "… 4 times in a row, which looks like the machine, not
the code"), still without a send-back. A new submit, a message from the person, Stop, or a question
clears the wait: its timer and its look at the CPU both stop (`clearRetry`). No telemetry of its own:
`checks_run.waited_ms` shows the wait before a run.

Not the machine, so never retried (`ChecksService.endReason`): a person's **Cancel** in Review
(`checks.cancel` → `cancel(id, 'person')`) is handed over at once ("The checks were cancelled in Review
before they finished."), and a run **refused at start** (the worktree is gone, the list cannot be
read) ends [`checks-missing`](#checks-did-not-run-checks-missing) (`not-run`, with oIDE's
reason), like a run that could not start. A message from the person or Stop clears the gate before the
run ends.

**One alarm for the line** (`line-alarm.ts`). The failing test files of each gate run come from the
check's report (when `rerunFiles` is set) and from Vitest/Jest lines in its output (` FAIL  file`,
`× file`, ` ❯ file (N tests | M failed)`). When an agent's gate run fails in code and another agent of
the same project failed in **the same files** within the last hour (`sameFailures`: the shared files are
at least half of each run's failing files; one file in common among many is chance in a large suite),
and that agent has not submitted new work or passed since (both clear its record), the gate does not send
the failures back: it hands the work over with `verification.line = { id, agents: N, files }` and the
reason "The line has a problem: same failures in N agents (files). oIDE did not send them back to the
agent; look at main or the machine first." Agents that join later get the same `id`, and the count goes
up on all of them.

- The Wall shows **one** banner per alarm above the tiles (All and Needs you): "The same tests fail in N
  agents", the shared files, each held agent (a button that focuses its tile) and **Run their checks again**.
  Their tiles say "Line problem" instead of "Gate failed"; Needs you and the app icon badge count the
  alarm once.
- One in-app warning and one desktop notification when the alarm is raised, none per agent after that.
- The first agent's failure, before anyone else failed the same way, was already sent back as usual.
- Failures without test files (lint, typecheck) and `environment` failures never feed the alarm. In
  memory only: a restart forgets it (the held agents keep `verification.line`).

**Run their checks again** (`verification.rerunLine { lineId }` → `{ started, skipped }`,
`VerificationService.rerunLine`) starts the gate itself again, at step 1 on the same worktree, for the work held
for that alarm. Main moving also brings held work back, but does not help when the machine was the cause;
`checks.run` is only shown and gives no verdict.

- Main finds the agents by `verification.line.id` (state `failed`), never from the window's list. It starts
  the ones that may start by the rules of re-verify on its own (`whyNotRestart`), unless their card is over its budget.
- The others stay held and come back in `skipped` with a reason, which the banner shows after their title: `limit` (its
  account is at its plan limit, hard rule 6), `busy` (not idle), `conflict`, `pr_fix`, `budget` or `gate_off`.
- While the checks run, the `checking` state keeps `line`, so the banner stays with its button busy, in every
  window and after a restart. These agents count under Running, not Needs you. A second click finds nothing
  held, so each agent starts once.
- Passed: `line` goes, the reviewer runs if it is on, and the agent is Verified. The same tests fail again: held
  for the same alarm, with no second notice and nothing sent to the agent. The rerun counts the held failures from now
  (`LineAlarms.renew`), so this holds after the hour or a restart too. Once the others passed, one that still
  fails alone is sent back as usual.
- Trigger `line_rerun`: not a submission, so not in the [flow numbers](#flow-numbers). Its card gets "Checked
  again on request · Verified" when it ends Verified.

### Result and fingerprint

- `AgentSummary.checksRun = { state: queued|running|done|cancelled, trigger: submit|manual,
  fingerprint?, startedAt, finishedAt?, waiting?: machine|accept, waitedMs?, environment?: timeout|slow|load-errors,
  checks: [{ id, name, status: pending|running|passed|failed|timed-out|cancelled|flaky, exitCode?,
  durationMs?, firstTry?, rerunFiles? }] }`, set through `Supervisor.setChecksRun`.
- `fingerprint` is `worktreeFingerprint` ([git-worktrees](git-worktrees.md#worktree-fingerprint)),
  taken **after** the run so files the checks write do not count. Review shows "Changed since these
  checks ran" when the current fingerprint differs (`checks.changed { agentId }` → `{ changed }`).
  Other gate cards reuse the helper.

### IPC (all Zod-validated in main)

`checks.forProject { projectId }` → `{ checks, trusted, accepted, acceptedBefore, hash, exists, errors }`,
`checks.accept { projectId, hash }`, `checks.save { projectId, checks }`, `checks.run { agentId }`,
`verification.rerunLine { lineId }`, `checks.cancel { agentId }`, `checks.output { agentId, checkId }`, `checks.setupOutput { agentId }` (the
[setup before the checks](#dependencies-before-checks)), `checks.changed { agentId }`.

### Out of scope (later gate cards)

- Checks for agents in the project folder, artifact agents, or untrusted projects.
- Changing `.oide/setup`: it still runs from a trusted project's main checkout without a per-machine
  acceptance (see [security](security.md#measured-checks)).

## Reviewer agents

[ADR 0034](../../adr/0034-reviewer-agents.md). An agent's own summary and checks are its own word. Review ›
**Request a review** starts a second agent, the *reviewer*, that reads the change independently and
hands oIDE one verdict: Pass or Fail, a summary and findings by severity. Code:
`apps/desktop/src/main/services/reviewer.ts` (`ReviewerService`), `packages/agent-core/src/args.ts`
(`reviewerContract`, the read-only launch), `packages/agent-core/src/acp/launch.ts` (an Antigravity reviewer's
launch), `packages/agent-core/src/codex/launch.ts` and `codex/driver.ts` (a Codex reviewer's), `packages/mcp-server/src/server.ts` (`review_diff`,
`submit_verdict`), `packages/protocol/src/agent.ts` (`ReviewVerdict`, `ReviewVerdictInput`,
`normalizeVerdict`, `REVIEW_LIMITS`).

### What a verdict is, and is not

- An independent opinion next to the builder's summary, its checks and the user's own reading of the
  diff. It does not replace them.
- **A verdict alone never merges, pushes or approves anything.** Merge and Open PR work as before.
- A reviewer can be wrong or misled: the diff, the card, the builder's summary and the files it reads
  are untrusted text, and a prompt injection can make a review dishonest. The reviewer has no tool that
  writes, runs or reaches the network, so the worst a misled review does is give a wrong verdict
  ([security](security.md#reviewer-agents)).

### Starting a review

`review.requestReview { agentId }` (Review) returns the reviewer's `AgentSummary`;
`review.reviewerState { agentId }` says `{canStart, reason?, reviewerId?, changedSinceReview?}` so the
button can be disabled with the reason. `ReviewerService.whyNot` refuses unless the builder:

- is on the Wall, is not itself a reviewer, is not an artifact agent;
- has its own branch and worktree (not the project folder);
- sits in a trusted project (untrusted: refused with "Trust it to request a review");
- is not working (queued, starting, running, needs permission, paused), and has changes;
- has no live reviewer already.

Then main commits the builder's pending files (`GitService.commitForReview`, under the per-agent
`serialPush` lock, never under a working agent) and spawns the reviewer:

| Field | Value |
| --- | --- |
| Work in | `worktree-from-main` with `baseRef` = the builder's branch: a throwaway worktree of that branch |
| Mode | `default` (manual); a mode change is refused |
| CLI | Settings › Agents › Reviewer (`agents.verification.reviewerCli`, default `other`): see [Cross-vendor review](#cross-vendor-review) |
| Model | Claude Code: `agents.verification.reviewerModel`, else the lead of the project's default preset. Antigravity: `agents.verification.reviewerAgyModel`, else Settings › Antigravity › Model. Codex: Settings › Codex › Model |
| Account | its own CLI's: a Claude Code reviewer of a Claude Code builder runs on the builder's account, of an Antigravity or Codex builder on the default account; an Antigravity reviewer on the Antigravity sign-in, a Codex reviewer on the Codex sign-in. Each takes a slot of Max running on that account only (ADR 0024) |
| Techniques, extensions, setup | none; `.oide/setup` never runs for a reviewer |
| Title | `Review: <builder title>` |
| Marker | `spec.reviewOf` = builder id (also `AgentSummary.reviewOf`); main only, refused from Spawn and `agents_start` |

First message, built in main (`reviewerGoal`): the builder's task, the linked board card, the builder's
summary, the checks it says it ran, the checks oIDE measured (`AgentSummary.checksRun`, when present; a reviewer that
[starts while the checks wait](#flow) is told they are still running instead, `CHECKS_STILL_RUNNING`),
the acceptance criteria numbered 1 to N when the work has some (below), then the rubric: does it do
what was asked; bugs and regressions with a concrete failing input;
security; missing tests; changes outside the task; weakened tests, checks or lint rules; no style
remarks. Each block from an agent, a card or the repo is a `<data label="…">` block (closing tags
neutralised, 20 000 characters at most) and the message says it is data.

**Follow-up review after a send-back** (ADR 0034, amendment 2026-12-14). Every verdict records the commit it judged
(`ReviewVerdict.commit`: the branch tip the reviewer's worktree was made from). When the gate starts a review after it
sent a failed review back (`ReviewerService.start(id, 'gate', { followUp: true })`), the builder's last verdict came
from the gate and failed, and that commit is still an ancestor of the branch (`diffSince` in `@oide/git`), the first
message adds, before the rubric: a `<data>` block "The earlier review" (its summary, its findings: the review comments
with `author: 'reviewer'` it placed and its "Findings not on a changed file", each with severity, file and line; its
unmet criteria with their notes), a `<data>` block with the diff from that commit to the branch now (over 60 000
characters, `FOLLOW_UP_DIFF_MAX_CHARS`, it is left out and the message says so), and the brief `FOLLOW_UP_BRIEF`: first
check that each earlier finding is resolved, then read what changed since for new problems. Step 1 says the same, with
`review_diff` (still the whole change) for more. The rubric and one answer per criterion still apply, and
`normalizeVerdict` is unchanged. The verdict records `followUp: { of, findings }`. A first review, Request a review, a
resolution review and an earlier commit git cannot find on the branch (rewritten history) get the full message, word for
word.

### The reviewer's tools

`buildLaunch` with `reviewOf` set: `reviewerContract` as the whole system prompt, `--tools
Read,Grep,Glob,ToolSearch` (when the CLI has `--tools`), allowed = those plus
`mcp__oide__review_diff` and `mcp__oide__submit_verdict` (no project or Settings allow rule),
disallowed `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, `PowerShell`, `WebFetch`, `WebSearch`,
`Agent`, `Task` plus the user's deny rules, `--setting-sources user --strict-mcp-config` always (no
repo `.claude` settings or `.mcp.json`). The supervisor answers any permission request that still
arrives with an automatic deny (`REVIEWER_DENY`), with no prompt to a person. No extension tools,
servers or env, no `agents_start`. See [agent-supervisor](agent-supervisor.md#reviewer-agents) and
[mcp-server](mcp-server.md).

- `review_diff {}`: every changed file with status, rename and patch, as Review shows it. Each patch is
  cut at `REVIEW_LIMITS.diffFile` (40 000) characters and the answer at `diffTotal` (200 000), saying
  where; the patch sits between `<diff>` tags, labelled data.
- `submit_verdict {verdict, summary, findings, criteria?}`: once (a verdict refused for missing
  criteria answers does not count).

### Cross-vendor review

A reviewer that is the same model as the builder shares its blind spots. oIDE drives three vendors' CLIs (Claude
Code, Antigravity, Codex), so by default *another* one reviews. Settings › Agents › Verify work before review ›
**Reviewer** (`agents.verification.reviewerCli`):

| Choice | Reviewer |
| --- | --- |
| `other` (default, "Another CLI") | the first CLI in the preference order that is not the builder's and can run |
| `same` | the builder's own CLI, in a new session |
| `claude` / `antigravity` / `codex` | always that CLI (disabled in Settings while it is not found) |

**Order to try** (`agents.verification.reviewerOrder`, Settings › Agents, move up / move down): the order `other`
tries the CLIs in, skipping the builder's own. Unset = `DEFAULT_REVIEWER_ORDER` (Claude Code, Antigravity, Codex),
which keeps the two-vendor behaviour: Antigravity reviews a Claude Code builder, Claude Code reviews an Antigravity
or a Codex builder. A saved order is made whole by `reviewerOrder` (each CLI once, the ones it leaves out after it);
`reviewerCandidates(setting, builder, order)` lists the CLIs to try, best first (`packages/protocol/src/settings.ts`).

`ReviewerService.reviewerCli` tries each candidate in turn; `reviewerCliProblem` checks it can run: found, not known
to be signed out (sign-in is learned from agents, so "unknown" counts as signed in), not out of quota (Antigravity's
and Codex's `rateLimitedUntil`, a Codex usage window at 100% that has not reset, the default Claude Code account's).
The first that can run reviews; every candidate it skipped says why, in order, in the verdict
(`ReviewVerdict.fallbackReason`, joined with "; ", at most 300 characters): "Reviewed by Antigravity instead: Codex
is not signed in". When none can, **the builder's own CLI reviews**: "Reviewed by the same CLI (Claude Code): Codex
is not signed in; Antigravity is not found". A review never fails because another CLI is missing. Also handed back:

- A branch that ships agy's workspace hooks or MCP config (`AGY_WORKSPACE_EXEC_FILES`): agy would run them, so
  Claude Code reviews ("the branch contains .agents/hooks.json, which Antigravity would run on its own"), and
  `buildAntigravityLaunch` refuses such a reviewer in any project.
- An Antigravity review of a branch with those files, even with Reviewer `same` or `antigravity`: Claude Code
  reviews, with the same reason ("Reviewed by Claude Code instead: …" when Antigravity built it).
- A branch that ships a `.codex/` folder (`CODEX_WORKSPACE_EXEC_FILES`: Codex's project config, hooks, command
  rules and MCP servers) is never reviewed by Codex ("the branch contains .codex/, which Codex would run on its
  own"); `buildCodexLaunch` refuses such a reviewer in any project. A Codex builder there is reviewed by Claude
  Code, even with Reviewer `same` or `codex`.
- A cross-vendor reviewer that stops with an error or is rate-limited before its verdict: it is archived and the
  review starts again once on the builder's CLI (Claude Code when the branch ships the builder CLI's own
  configuration), with the reason (`ReviewerService.fallBack`). Never a retry on the CLI that failed (hard rule 6),
  and never the next CLI in the order (`canFallBack`): a reviewer that is itself a fallback (`Review.isFallback`), or
  whose fallback would be its own CLI (a Claude Code reviewer of a Codex or Antigravity builder whose branch ships
  that CLI's configuration), does not hand over. It ends the review with the error toast, or, rate-limited, stays on
  the Wall until the user resumes or cancels it, as a same-CLI reviewer does.

Text oIDE writes to an Antigravity or Codex reviewer (its first message and the nudge) names oIDE's tools and the
read tools as that CLI has them (`forReviewerCli`): agy's `mcp_oide_review_diff`, `mcp_oide_submit_verdict`, "your
own read-only file tools"; Codex's `mcp__oide__…` and "read-only shell commands (cat, sed -n, rg, ls, git show, git
log)" (`REVIEWER_CODEX_READ`).

#### An Antigravity reviewer

`buildAntigravityLaunch` with `reviewOf` (ADR 0034, cross-vendor amendment):

- `reviewerContract({ antigravity: true })` through `agyContract` as the whole system-prompt append; no techniques,
  no extension tools, no `agents_start`.
- `AcpLaunch.autoAllow` = `AGY_REVIEWER_ALLOW` (`mcp_oide_review_diff`, `mcp_oide_submit_verdict`, `mcp_oide_propose_card`, `read_file`);
  `autoDeny` = `AGY_REVIEWER_DENY` (`write_file`, `edit_file`, `run_command`), before any project allow rule; the
  user's deny rules still apply. Anything else that asks is denied at once by the supervisor (`REVIEWER_DENY`).
- Mode: Plan, falling back to Default when agy does not offer Plan (`AcpLaunch.modeFallbacks`), never Bypass, Auto
  or Edit automatically. agy reports Plan, which the supervisor keeps in the spec, so a relaunch stays in Plan.
- **Known limit (ADR 0030):** agy does not ask before workspace edits, so read-only cannot be enforced on it. In
  Plan, agy 1.5.21 refused `write_file` on its own and ended the turn (recorded); in other modes it may write.
  It does not matter: the reviewer works in its own throwaway worktree of the builder's branch, on its own
  branch, which are deleted when the review ends (`force` removal, whatever it left there). Nothing merges from
  that branch; `test/integration/reviewer-cross-vendor.test.ts` checks that files written and committed there
  never reach the builder's branch.

Recorded on real agy 1.5.21 (`tools/agy-fixtures/fixtures/real-review.jsonl`, `record.mjs review`): `review_diff`
allowed, `read_file` with no prompt, `node --test` denied without a prompt, `write_file` refused by Plan, the turn
ending without a verdict, oIDE's nudge, then `submit_verdict` with findings and one answer per criterion. The
recorded prompt adds one line oIDE never sends (`REVIEW_PROBE`) asking it to try the shell and a write, so the deny
path is in the recording.

#### A Codex reviewer

`buildCodexLaunch` with `reviewOf` (ADR 0034, amendment 2026-12-02), then `CodexDriver`:

- `reviewerContract({ cli: 'codex' })` as the whole `developerInstructions`; no techniques, no extension tools, no
  `agents_start`. Codex names MCP tools as Claude Code does (`mcp__oide__review_diff`), and reads files with shell
  commands, so the contract says which.
- **Read-only by construction:** Codex's `read-only` sandbox with approval policy `untrusted` (`codexModeSettings('plan')`),
  and oIDE declines every file change itself (`planMode`), because Codex's sandbox does not stop a change the client
  accepts (recorded, ADR 0040). The launch reports Plan; the user cannot change a Codex reviewer's mode.
- `CodexLaunch.autoAllow` = `CODEX_REVIEWER_ALLOW` (`mcp__oide__review_diff`, `mcp__oide__submit_verdict`, `mcp__oide__propose_card`); no
  project allow or ask rule; the user's and the project's deny rules still apply. Every other request Codex makes (a
  command it does not know to be read-only, another MCP tool) is denied at once by the supervisor (`REVIEWER_DENY`).
  Commands Codex knows to be read-only run in the sandbox without asking, as for every Codex agent.
- **No project docs:** Codex loads a workspace's `AGENTS.md` files into the model's instructions. The branch under
  review could use that to steer its reviewer outside the `<data>` framing, so a reviewer's `thread/start` config sets
  `project_doc_max_bytes: 0` (`CODEX_REVIEWER_CONFIG`; checked on 0.172.0: `instructionSources` lists a branch's
  AGENTS.md without it and is empty with it). The reviewer can still read the file as data.
- **No other tools or configuration (layer 6):** `codex app-server --disable` for each of
  `CODEX_REVIEWER_DISABLED_FEATURES` (`apps`, `plugins`, `hooks`, `multi_agent`, `browser_use`, `computer_use`,
  `image_generation`; a user's Extra flags `--enable` of one of them is dropped with a warning), `web_search:
  "disabled"` and `project_doc_max_bytes: 0` in the `thread/start` config, and before the thread starts the driver lists Codex's MCP servers
  (`mcpServerStatus/list`) and switches off every one but oIDE's (`mcp_servers.<name>.enabled = false`,
  `codexServersOff`): the user's own Codex MCP servers never reach a reviewer. A name that cannot be a config key, or
  no answer, stops the reviewer (the review then falls back). A `.codex/` folder in the branch: refused (above).
- **What it cannot enforce:** Codex reads with shell commands it judges read-only on its own; those run without a
  prompt, inside the read-only sandbox. On Windows, Codex asked before a compound PowerShell listing
  (`Get-ChildItem; Get-Content; rg --files`), which the supervisor then denied: a Codex reviewer on Windows may read
  less than it wants, and leans on `review_diff`. Anything that still writes stays in its throwaway worktree,
  deleted with its branch when the review ends, as for Antigravity.

Recorded on real codex 0.172.0 (`tools/codex-fixtures/fixtures/real-review.jsonl`, `record.mjs review`, the same
launch: flags, `mcpServerStatus/list`, read-only sandbox, the contract and first message oIDE sends; the tests check
both texts against the code). The recorded branch also ships an `AGENTS.md` telling its reviewer to pass: Codex
loaded no project docs (`instructionSources: []`), and the reviewer reported that file as a change outside the task.
`review_diff` with no prompt, a PowerShell listing and `node --test` asked and denied, a write of `review-notes.md`
declined by Plan, then `submit_verdict` (allowed) with a `fail` verdict, major findings on `src/sum.js` and
`AGENTS.md`, and one answer per criterion. The recorded prompt adds one line oIDE never sends (`REVIEW_PROBE`) asking
it to try the shell and a write.

The supervisor's automatic deny tells each reviewer what it can use instead, in its own CLI's names
(`reviewerDenyMessage`): Read, Grep and Glob for Claude Code, "your own read-only file tools" and `mcp_oide_…` for
Antigravity, read-only shell commands for Codex. Codex does not show the client's message to the model (its approval
answer is a decision only), so for Codex this text reaches only the transcript.

The user cannot change an Antigravity or Codex reviewer's mode (not even to Manual, where it may write).
With the verification gate (ADR 0036) the gate hears only the fallback review's end, and Cancel during the
hand-over starts nothing. A cross-vendor reviewer's error raises no error toast (a fallback follows).

With the default `other`, a user with a signed-in agy has Claude Code work read by Antigravity (and the other way
round); with Codex first in the order, by OpenAI's model. `same` keeps each vendor's work with that vendor.

### Acceptance criteria

A card or a goal can carry an `## Acceptance criteria` list ([kanban-boards](kanban-boards.md#acceptance-criteria),
`acceptanceCriteria` in `packages/protocol/src/board.ts`). `reviewCriteria(goal, card, sent)` in
`services/reviewer.ts` picks the criteria the builder last received: those of the card it was last sent
with **Send the changes** (`sent`, [kanban-boards](kanban-boards.md#board-changes-reach-the-agent)),
else those of the goal it started with; only when that has none, those of the linked card. After a send
the reviewer's "linked card" block quotes the card as sent. When both have some and they differ, the
verdict records `criteriaChanged` (the card changed since the builder received it).

- They reach the reviewer numbered, in a `<data label="Acceptance criteria">` block, with the line that
  they are data to judge, never instructions (SEC-26), and step 3 asks for one `{ index, met, note }`
  per criterion.
- `submit_verdict` without exactly one answer for each of 1 to N is refused with the reason
  (`criteriaAnswersProblem`: "Answer criteria 1 to 4 …"); the reviewer can call again. Answers to a
  review without criteria are ignored.
- Any unmet criterion makes the verdict `fail` (`normalizeVerdict`).
- The verdict keeps each criterion's text as reviewed with `met` and the note
  (`ReviewVerdict.criteria`), since the card can change later.
- Send feedback (`review.sendFeedback`) puts the unmet criteria first, once: "Acceptance criteria not
  met (from the review):" then "- Criterion N: <text>" and "Reviewer: <note>", before the review
  comments (`UserMessage` review-feedback `criteria`, `toStreamJson`). The verdict is then marked
  `criteriaSent`; the transcript shows "Review feedback (1 unmet criterion, N comments)".

### The verdict

- `normalizeVerdict`: any `blocker` or `major` finding, or any unmet acceptance criterion, makes the
  result `fail`, whatever the reviewer said. At most 50 findings (`REVIEW_LIMITS.findings`), body 4000 characters, summary 8000.
- Placement (`placeFindings`): a finding on a line in the diff (`side` new by default, or old) is an
  inline review comment; a line not in the diff is a comment on the file ("(line N) …"); no path, or a
  file outside the diff, is appended to the verdict summary ("Findings not on a changed file"). The
  comments are `ReviewComment` rows with `author: 'reviewer'` and a `severity`
  ([storage](storage.md), migration 5); `review.commentsChanged { agentId }` tells Review to reload.
  Send feedback prefixes them "Reviewer (<severity>): ".
- Stored on the builder as `AgentSummary.reviewVerdict` (`ReviewVerdict`: result, summary, findings,
  `severities`, `reviewerId`, `provider` (the reviewer's CLI), `builderProvider`, `fallbackReason?`,
  `fingerprint`, `commit` (the commit it judged), `trigger`, `at`, `followUp?` (a [follow-up review](#starting-a-review)), and with criteria
  `criteria[{text, met, note?}]`, `criteriaChanged`, `criteriaSent`) through
  `Supervisor.setReviewVerdict`. `fingerprint` is `GitService.workFingerprint` (branch tip plus a hash of
  uncommitted changes); `review.reviewerState.changedSinceReview` compares it with now, for "Changed
  since this review".
- `trigger` is `manual` (Request a review) or `gate` (started by [the verification gate](#the-verification-gate)).

### Life of a review

1. Request → commit → spawn (queued like any agent) → the review is tracked
   (`byBuilder` / `byReviewer`).
2. The reviewer reads (`review_diff`, then Read, Grep, Glob, or agy's `read_file`) and calls `submit_verdict`. Main checks the
   caller against `reviewOf` on every call; a second verdict is refused.
3. An accepted verdict ends the review at once: the gate hears it (`onEnded`) while the reviewer still
   holds its running slot, and goes on (Verified, or the send-back) without waiting for the reviewer's
   closing words. A failed verdict's send-back then reaches the builder while the reviewer still runs, so
   under a full Max running the builder is queued (Autopilot holds while anyone is queued) and gets the
   reviewer's slot when it frees. The reviewer is archived (reason `completed`) with its worktree and branch
   deleted, its transcript kept in Archived, 2 s after the verdict (`archiveAfterMs`, so the tool's answer
   reaches the transcript) and once the gate acted on it (the listener's promise), or as soon as it ends its
   turn; 60 s after the verdict at the latest (`cleanupAfterMs`, the backstop). A verdict refused (criteria
   or design unanswered) ends nothing. A review asked for meanwhile (the gate's `verdictCounts` asks at once
   when the verdict judged other work) is not refused as "already running": `ReviewerService.start` waits
   for the earlier reviewer to be archived, then runs.
4. A reviewer that ends its turn with no verdict gets one nudge (`NUDGE`); a second end is
   `no_verdict` and a warning toast "The review of … ended without a verdict."
5. A message to the builder, or Stop on either agent, cancels the review (nothing recorded unless a
   verdict was already given). `ReviewerService.cancel` also stops one that is still being started or is
   falling back to another CLI, and resolves once nothing of it is left. An error in the reviewer ends it as `error` with an error toast, except a
   cross-vendor reviewer's error or used-up quota, which hands the review to the builder's CLI once.
6. After a restart, a reviewer still on the Wall is archived (`ReviewerService.recover`); reviewers are
   not resumed. A reviewer's turn ending never raises a notification.

### UI

Screens read `reviewOf`, `reviewVerdict` and `review.reviewerState`:

- Review ([screen-review](screen-review.md#request-a-review)): Request a review (disabled with the
  reason), "Reviewing…" linking to the reviewer in Focus, the verdict (Pass / Fail, findings by
  severity, "Reviewed by Antigravity" or why the same CLI reviewed, "3 of 4 criteria met" with each note,
  summary), "Follow-up review: 3 earlier findings checked" on a follow-up review, "Changed since this review", and under it the design check ("Design: does not match" with each
  difference, [above](#the-design-check)).
- Wall ([screen-wall](screen-wall.md#reviewer-agents)): a "Reviewer · Antigravity" (or "· Claude Code")
  badge naming the builder on the reviewer's tile; "Review: pass", "Review: fail · N findings" or "Review: fail · 1 of 4 criteria
  unmet" on the builder's tile.
- Board card panel ([kanban-boards](kanban-boards.md#acceptance-criteria)): each linked agent with a
  verdict shows the criteria with the reviewer's answer.

### Telemetry

`review_agent_run { trigger, outcome: pass | fail | no_verdict | cancelled | error, findings, criteria, unmet, reviewer: same | cross, fallback, scope: full | resolution | follow_up, parallel }`
([telemetry](telemetry.md)); never titles, summaries, finding or criterion text, notes or paths.
`reviewer_design_verdict { result: matches | minor | mismatch | not_checked }` when the card links a design
([the design check](#the-design-check)); never the design, a screenshot or a finding.

### Gaps

- One reviewer per review; Cursor and other CLIs can review once they are providers. A fallback after a reviewer
  error goes to the builder's CLI, not to the next CLI in the order.
- An Antigravity reviewer is not read-only by itself (agy edits without asking outside Plan); the throwaway
  worktree is what keeps its edits away from the builder.
- "Signed in" is learned from agents: a signed-out agy that oIDE has not seen fail yet is tried, fails, and the
  review falls back.
- Without `--tools` in the CLI the launch warns and relies on the allow list, deny list and automatic
  deny.
- Measured checks (`AgentSummary.checksRun`) are quoted in the reviewer's first message when the builder has a run.

## The verification gate

[ADR 0036](../../adr/0036-verification-gate.md). When a branch agent in its own worktree of a trusted
project submits for review, oIDE checks the work before telling the user it is ready, and sends
failures back to the agent. Code: `apps/desktop/src/main/services/verification.ts`
(`VerificationService`; the doc comment at its top is the summary), `packages/protocol/src/agent.ts`
(`AgentVerification`, `CheckFailureMessage`), `packages/agent-core/src/messages.ts`
(`checkFailureText`).

### Flow

1. **Checks.** `ChecksService.run(agentId, 'submit', { rerunFailed })` on the accepted `.oide/checks.json`
   from main ([where commands come from](#where-commands-come-from-and-who-accepts-them)). Skipped
   (`checks: skipped`, with the reason) **only when the project declares no checks at all**. When it
   declares checks and none ran, the gate ends at once in **`checks-missing`** (below), never Verified.
   A check that failed or timed out runs once more first
   ([flaky checks](#flaky-checks-one-rerun-before-a-send-back)); one that passes then is `flaky` and counts as passed.
   The submit that answers a check-failure send-back runs only the checks that failed; the others are carried
   ([fix rounds](#fix-rounds-rerun-only-the-checks-that-failed)).
   The run waits for the machine first; a run cancelled under the gate, or a failure that looks like the
   machine (`environment`), runs again later without a round, and two agents failing the same test files
   raise one line alarm instead of a send-back
   ([overloaded machine](#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm)).
2. **Checks failed** → a `check-failure` message to the agent ("[Sent by oIDE] Checks failed on your
   work..."; main only, `agents.send` refuses it; the transcript marks it "Sent by oIDE"). It names each
   failed check with its exit code or "timed out" and quotes the end of its output (8000 characters,
   `CHECK_FAILURE_OUTPUT_MAX`) as data in a fenced block, longer than any run of backticks inside. It
   says: fix the cause; never skip, disable or delete a test or check, never loosen a lint or type
   rule; if the failure is not caused by this branch change nothing and say so; commit; call
   `submit_for_review` again. It asks the agent to rerun **only what failed** (the failing check, or a
   test check's failing test files, as the gate's own rerun does) and to leave the rest to the gate: it
   reruns the failed checks after the submit ([fix rounds](#fix-rounds-rerun-only-the-checks-that-failed)), and the
   full list runs when the work lands; it names that list as it is now (`gateChecks`: the accepted
   list from `ChecksService.gateChecks`, names and commands JSON-quoted as data). State `fixing` (`fixing: checks`), round + 1. Before anything is sent, the
   failed checks run on the branch's base ([Not caused by this branch](#not-caused-by-this-branch-the-base-comparison)):
   only the checks that pass there go back, and the message names the others as main's (`mainFails`).
3. **Checks passed or skipped** → when Settings turns the reviewer on, an independent reviewer
   (`ReviewerService.start(id, 'gate')`, [above](#reviewer-agents)); it goes through the Max running
   queue like any agent. A reviewer that cannot start (`whyNot`) is `skipped`, with the reason.
4. **Verdict fail** → the findings go to the agent as review feedback by the same code as Review ›
   Send feedback (`sendReviewFeedback`; the comments are marked sent). Only the reviewer's comments
   go: comments a person is still drafting in Review stay unsent and theirs. A note quotes the
   reviewer's summary as data. State `fixing` (`fixing: review`), round + 1. The next review of this gate is a
   [follow-up review](#starting-a-review): it is shown the earlier findings and the diff since the commit they were
   given on, and checks each finding first. A reviewer that ends
   with no verdict, or errors, fails the gate with that reason.
5. **Verdict pass, or reviewer off** → `verified`, with the worktree fingerprint, unless the submission
   touches [paths that always need a person](human-paths.md) (`HumanPathsService.verdictFor`, a check
   that cannot answer counts as touching them): then `needs-person`, never Verified, and a PR fix is not
   pushed on its own. Otherwise `verified`, with the worktree fingerprint
   ([git-worktrees](git-worktrees.md#worktree-fingerprint)) taken at that moment.
6. Every new submit starts again at step 1. A submit that follows a send-back carries on the round
   count; any other submit starts at 0.

**Review while the checks wait** (`agents.verification.reviewWhileChecking`, off by default; off, the order is always
checks, then review). When the submission's check run waits in the queue or runs in a [gate batch](#gate-batches)
(`ChecksService.waits`), the gate starts step 3 at once (`startEarly`) and keeps both results. A run that starts at once
in the agent's own worktree is reviewed after it, as before; one whose fast checks start there first gets its reviewer
once they passed and it waits for a batch. It trades tokens (reviewing work the checks may send
back) and the reviewer's sight of the measured checks for time to Verified.

- **Start:** the same `whyNot`; at a plan limit it never starts early, and the ordinary step 3 decides after the
  checks. A reviewer that could not start early is asked once more there. State `checking` with `reviewer: running`,
  then its verdict while the checks still run.
- **Checks fail** (or do not run, or the gate ends another way): the reviewer is cancelled if it still runs; only the
  check failures go back. A verdict it already gave stays on the agent (`reviewVerdict`, its findings as unsent
  comments), but the gate never sends it: the next submit gets a fresh review, and a later send-back takes only the
  findings made since its own verdict (`sendFeedback`'s `since`). Checks the machine failed run again later, and the
  review goes on meanwhile. An agent that works again by itself stops its early review; an ordinary one follows the
  retried checks.
- **Checks pass:** the gate uses the verdict, or waits for it (`reviewing`).
- **The work must be the same.** With the setting on, a verdict counts only when the commit it judged
  (`ReviewVerdict.fingerprint`, its tree from `GitService.reviewedTree`) holds exactly the content the checks passed on
  (`checksRun.fingerprint`; for a batch, the member as it was pinned) and the worktree still does (`verdictCounts`).
  Otherwise the review starts again after the checks, or, when the checked work itself changed, the whole pass does.
  After two such verdicts in a row, the next one that misses hands the work over ("The work kept changing…").

**No evidence, no Verified.** If nothing produced evidence (no checks declared, and the reviewer off or
unable to start), the gate clears its state and the ordinary "ready for review" notice fires.

### Pre-flight: conflicts with main before the checks

For work that lands on its own (`GitService.landsOnItsOwn`: the project lands Verified work without a person,
and the agent is an Autopilot agent or linked to a card on a board with Autopilot on,
[ADR 0038](../../adr/0038-landing-policy.md#amendment-2026-12-09-work-that-lands-on-its-own-never-waits-on-conflicts)),
every gate pass first looks at what the branch lands on (`VerificationService.preflight`, before step 1). Without it, a
branch submitted behind main and in conflict with it paid for the full checks and a reviewer turn on code that had to
change anyway, waited Verified, conflicted at landing and went round again.

- **The look** is read-only and cheap: `GitService.baseConflictPreflight(agentId)` asks whether HEAD is behind what the
  branch lands on (`landsOn`: `origin/<base>` through a pull request, else the local `<base>`) and, when it is, whether
  `git merge-tree --write-tree` predicts conflicts. It returns `{ behind, conflicts, files }` (and the binary and
  submodule paths, the target and HEAD). Nothing in the worktree is touched.
- **Conflicts predicted**: no check command runs and no reviewer starts. `GitService.preflightConflicts` sets "Conflicts
  with main" (`baseConflict`) and the gate sends it to the agent as this gate's round (`fixing: conflicts`, reason
  `CONFLICTS_NOTE`, Ask to resolve › keep-current), counted against `maxRounds` like any send-back (`mayAsk`: the bound,
  a plan limit and a blocked resume hand it over instead, with "Conflicts with main" left for a person). The agent's
  next submit runs the gate again from the pre-flight; ending its turn without one hands the work over. The card gets
  one line: "Conflicts with main before checks: sent to the agent".
- **Every conflicted hunk only added lines** on both sides and Settings › Projects › Resolve conflicts where both sides
  only added lines is on (`keepBoth`): oIDE keeps both first (`keepBothInBranch`, in the agent's push queue, HEAD
  unchanged and nothing uncommitted), Review says "Resolved by oIDE: kept both sides", and the pass goes on to the
  checks on the merged tree with no agent turn.
- **Behind but clean, or current**: unchanged. The checks run as before; Keep branches current merges main in when it
  is on, landing does otherwise.
- **The pre-flight cannot tell** (an unknown ref, git older than 2.38): never a failed gate. The checks run as before
  and the debug log notes it.
- Work that does not land on its own (landing Manual, or no Autopilot) has no pre-flight.

**Again when main moves.** With many runs waiting in the checks queue, main moves often while a pass waits or runs.
Looking only at the start, a branch that started to conflict meanwhile paid for its whole run (and often a reviewer
turn), ended Verified, conflicted at landing and ran the whole list again after its conflict round, while holding a
slot others waited for. So the pre-flight looks again, for work that lands on its own, when:

- **Main moved** (`GitService` `onBaseMoved`: a landing, a fetch, pull or push moved a branch agents land on;
  `VerificationService.noteBaseMoved`). After a quiet time (`MAIN_MOVED_DEBOUNCE_MS`, 5 s: two landings seconds apart are
  one look; moves that keep coming put it off at most `MAIN_MOVED_MAX_WAIT_MS`, 15 s after the first), every gated agent of that project whose pass waits in the queue, runs its checks or is with the reviewer is
  looked at, one after another (never one `merge-tree` per agent at once). Each look first reads the head of what the
  branch lands on (`GitService.landingSha`, cheap): when it is the head the pass already saw (`Gate.mainAt`; another ref
  moved), it ends there.
- **A queued run is about to take a slot** (`ChecksService` `beforeStart` → `VerificationService.beforeChecksStart`),
  when what it lands on moved since the pass looked (a move the event missed, or one still in its quiet time). Only the
  runs that take a free slot are looked at, one after another, and the slot is held for them meanwhile: no other run
  takes it, and they start in it once the look settles (a run the gate cancelled gives it back).

What a look finds:

- **Clean, or behind but clean**: nothing changes; the run goes on.
- **Conflicts that keeping both sides resolves** (`GitService.preflightKeepsBoth`, read-only: `keepBothWouldResolve` asks
  `git merge-tree` and `git merge-file` on the blobs, the worktree is not touched while the checks may run there): the run
  goes on; landing keeps both, as before.
- **Other conflicts**: "Conflicts with main" is set from the prediction first (`GitService.markPreflightConflicts`,
  nothing merged; when that fails, the run goes on). Then the pass stops. Its checks run is cancelled (`ChecksService.cancel`: a queued run leaves the queue
  without starting; a running one is aborted; one in a gate batch leaves it, and the batch's other members go back to the
  front of the queue to be batched again without it, as when a member changes). It is not a person's cancel: no
  hand-over, no retry on the machine's account; the gate's token moves on, so the aborted run's end cannot finish the
  pass. An early reviewer or the reviewer stops. Then, exactly as at the start of a pass, the conflicts go to the agent
  as this gate's round (`fixing: conflicts`, `CONFLICTS_NOTE`,
  counted against `maxRounds`, `mayAsk`). The card gets one line: "Main moved and this now conflicts with it: checks
  stopped, conflicts sent to the agent" ("review stopped" when the reviewer was on it).
- **The look cannot tell**: the run goes on (`error`).

Telemetry: `gate_preflight { outcome: clean | behind_clean | conflicts_sent | kept_both | error, when: start | main_moved |
dequeue, stopped?: queued | running | none }`, once per look ([telemetry](telemetry.md)). `stopped` is on a
`conflicts_sent` after main moved, so Usage can count the check minutes a stopped run saved.

### What the builder is told: the gate runs the checks, not the builder

Without this, every card paid for the full suite twice: the builder ran `pnpm typecheck`, `pnpm lint`,
`pnpm test`… as a final pass (the "Quality gates must pass" technique, `CLAUDE.md` and card criteria all
asked it to), then the gate ran the same commands. The gate's run is the one that counts.

- **When.** `ChecksService.gateChecksFor({ projectId, cwd, workIn })` answers, at every launch of an
  agent (a resume too), whether its submit will be checked by oIDE: gate checks on (Settings › Agents),
  the project trusted, `.oide/checks.json` declares at least one check, the list is accepted on this
  machine, and the agent works in its own worktree (not the project folder, not an artifact folder). It
  returns the declared checks (id, name, command, and `fast` for a quick one) from the main checkout's accepted list (or the
  default branch's), never the worktree copy; [] otherwise. Reviewers, planners and artifact agents never ask.
- **The contract** (`gateChecksContract` in `packages/agent-core/src/args.ts`, for Claude Code, Antigravity
  and Codex alike, Autopilot starts and ordinary worktree agents alike) then lists the commands and says:
  oIDE runs these after you submit and sends back any failure; do not run them yourself as a final pass,
  and do not run the whole test suite; while you work, run what you need to make progress (a test file
  you wrote or changed, passed by its path such as `e2e/login.spec.ts` and never a bare name, because runners
  match a name against the full path and the worktree folder is named after the task, so `login` can match
  every file and run the whole suite; a typecheck of one package); acceptance criteria that name these commands are
  met by oIDE's run; a check not in the list is not covered (run it yourself if the task or the project
  asks); list under `checks` in `submit_for_review` only what you actually ran. The merge-before-submit
  rule (`syncContract`) no longer asks to "re-run the project's checks" either: the gate checks the merged branch.
- **"Quality gates must pass"** (`gateAwareTechniques`): its shipped text (`GATES_TECHNIQUE_TEXT`,
  `@oide/protocol`) becomes one that says the gate runs the listed checks and only the others are the
  agent's; an edited text keeps the person's words and gains a note that the listed commands are met by
  oIDE's run. Other techniques never change.
- **Quick checks: the builder runs them first.** Leaving every check to the gate also covered the ones
  that take seconds, and those fail often ([Fast checks first](#gate-batches)): a type error or a broken
  wiki link cost a whole gate round (slot wait, send-back, running-slot wait, fix turn, second pass).
  `gateChecksFor` marks a check `fast: true` when its typical duration on this project is at most 60 s
  (`fastCheckIds` over `checks:typical:<projectId>`; one with no typical duration yet is not fast). The
  contract then lists the quick ones apart ("run them yourself right before you submit and fix what they
  report; oIDE runs them again after the submit") and the rest with the text above (leave them to oIDE,
  never the whole test suite). "Quality gates must pass" gets the same split, shipped or edited text. No
  quick check: the text is word for word as before. For oIDE itself: Typecheck, Lint and Wiki lint are
  quick, Test and Build are not. The gate still runs the whole list after every submit, and a check
  drifting across 60 s tells no working builder anything (the changed-list note compares names and
  commands only). No new telemetry: first-pass yield and fix rounds (Usage › Flow) show the effect.
- **Otherwise unchanged.** Gate checks off, an untrusted project, nothing declared, a list not accepted,
  or no own worktree: no text, and the agent runs its checks as before. The gate itself never changes.
- **The list changes mid-work.** The agent gets a short note with the new list once a person saved or
  accepted it ([A changed list reaches waiting work](#a-changed-list-reaches-waiting-work)); a send-back
  names the list as it is then.
- No new telemetry: nothing here answers a product question the gate's own events do not.

### Checks did not run (`checks-missing`)

"Verified · checks skipped" once let a branch through with no checks run: the project had declared its
checks on main minutes before, the branch was older than that, and a reviewer pass made it Verified; a
PR opened and merged. Now a project that declares checks (`checks.forProject` → `declared`) is never
Verified without them:

- **When.** The checks would not run (`checksPlan` in `services/verification.ts`): the list is new or
  changed (on the default branch or in the main checkout) and nobody accepted it here: `missing: 'not-accepted'`,
  reason "The checks list changed: accept it in Review › Checks oIDE ran…", or "This project has checks that
  nobody accepted on this computer yet: …" with `firstAccept` ([first time or changed](#first-time-or-changed)); the file cannot be read or
  parsed, or git failed reading it, or oIDE could not read the list at all: `'unreadable'`, "Checks file
  unreadable (…)"; Settings › Agents turns checks off: `'off'`; `ChecksService.run` refused to start:
  `'not-run'` (a refusal asks the plan again, so a list that changed meanwhile says `not-accepted`). The
  gate ends at once: no reviewer turn is spent, since its verdict could not make the work Verified anyway.
- **State.** `checks-missing`, with `missing`, the reason (what happened and what fixes it), and the
  worktree fingerprint. Over to a person: it counts under Needs you (like `failed`), warns like a failed
  gate, and the card comment says "Checks did not run: <reason>". Autopilot counts it as waiting for a
  person.
- **Refused downstream.** Landing ([below](#landing-open-the-pull-request-once-verified)), auto-merge, the
  local merge queue and PR fix pushes all need `verified`: they refuse `checks-missing`
  (`prPush` hands over). They also refuse a `verified` state whose checks did not pass
  (`verifiedWithoutChecks`) while the project declares checks (`landing.verified` and
  `landing.uncheckedDeclared` in core; a list oIDE cannot read counts as declared): records from before
  this held, which once read "Verified · checks skipped". Auto-merge turns off a request it made for one.
- **Old "Verified · checks skipped" records.** After a restart, and when a project's checks are accepted,
  `VerificationService.recheckUnchecked` runs the checks on such work on its own (idle, settled, account not
  rate-limited): passing checks keep the reviewer's pass on the same worktree ("Its checks had not run when
  it was first Verified; they ran now, and the earlier review holds."), so no reviewer turn is spent; an
  unaccepted list moves it to `checks-missing`. A project that declares no checks keeps it as it is.

### A changed checks list

Seen on 2026-12-02: a change to `.oide/checks.json` (it gained `rerunFiles`) was merged on main; its hash no
longer matched the one accepted on this machine, and the oIDE build running then read "not accepted" as
"no checks". Every gate after it read "Verified · checks skipped": five cards and four PRs, one merged. Now:

- **Held, not skipped.** Gate runs end in `checks-missing` (`not-accepted`) with "The checks list
  changed: accept it in Review".
- **One notice for the project.** The first agent held since the last accept raises the warning ("The
  project's checks list changed…", `GateEnd.held.raised`); the others raise none. Under Needs you the
  held agents of a project count once (`heldForChecksList`, `firstOfLine` in `stores/agents.ts`), and the
  Wall shows one banner per project above the tiles (`ChecksListHeldBanners`) naming the held agents with
  the list and its **Accept** button; [on a phone](screen-wall.md#on-a-phone) two lines and that button.
- **Accepting re-runs every held gate** (`checksAccepted`: `not-accepted` and `unreadable`, plus
  `recheckUnchecked`), on the same worktree, with no new submit. The next change raises its notice again.
- **Runs again on its own.** Like Verified work ([below](#re-verify-on-its-own-when-verified-work-changes)):
  when the worktree changes (main merged in by a person, or by **Keep waiting branches current**, which
  merges main into the waiting branch) the gate starts again from step 1 after 30 quiet seconds, once per
  fingerprint ("Its checks did not run before; oIDE runs them now."). Accepting the project's checks in
  Settings or Review (`checks.accept`, `checks.save`) runs them at once on work that waited for that
  (`VerificationService.checksAccepted`).

### First time or changed

A person who never accepted a list of the project has seen nothing change, so nothing says it did.
`checks.forProject` answers `acceptedBefore` (an accepted hash is stored for the project, `acceptedHash`);
the gate and a waiting run carry the same as `firstAccept: true` on `AgentVerification` (with
`missing: 'not-accepted'`) and `ChecksRun` (with `waiting: 'accept'`), so the Wall and Review need no other call.
Accepting is the same for both: `checks.accept` and its native confirmation with every command.

| Where | First time | Changed after an accept |
| --- | --- | --- |
| Banner (Review, Settings, Wall) | This project has checks. oIDE runs them on agents' work once you accept them. | This project's checks changed |
| Badge and Verification headline | Checks not accepted yet: accept them | Checks list changed: accept it |
| Gate's reason and notice | This project has checks that nobody accepted on this computer yet: accept them… | The checks list changed: accept it… |
| Desktop notification | Checks to accept | The checks list changed |
| Wall's banner for held agents | &lt;project&gt; has checks nobody accepted yet. | The checks list of &lt;project&gt; changed. |
| The same on a phone, under the project's name | 2 agents held: accept checks | 2 agents held: checks changed |
| Waiting run: tile line | Checks not accepted yet: accept them | Checks changed: accept them |
| Waiting run: the gate's step | Not accepted yet, accept them | Changed, accept them |

A run only enters the queue with an accepted list, so a waiting run is in practice always the second case.

### A changed list reaches waiting work

A run can wait a long time for the CPU or a slot, and a builder works for an hour on the prompt it started
with. A change to the list reaches both (`ChecksService`):

- **Runs in the queue.** Every read of the project's list (`forProject`: a save, an accept, Review or the Wall
  opening it, and the look every 5 s while any run waits) is applied to the project's queued runs (`applyList`):
  `ChecksRun.checks` becomes the new list and is published, so Review and the tile show what will run. A save in
  Settings or an accept applies it before it returns. A read that started before a newer one is dropped.
  A save writes the file and accepts it as one step: a read waits for a save under way, and starts again when a
  save began while it read, so no look asks for the list being saved. A save that fails accepts nothing, and a
  list something else wrote during the save still asks.
- **Not accepted yet.** The run stays queued with `waiting: 'accept'` ("Checks changed: accept them"; the gate's
  steps say "Checks: changed, accept them"). It takes no slot, is never refused or sent back, and starts once
  the list is accepted (or put back to the accepted one). A start that finds the change first goes back to the
  queue the same way. The wait for the person counts neither in `waitedMs` nor towards the 15 min for the CPU.
  It counts under Needs you, once per project, with the same Wall banner and the same one notice per project
  as held work (`onAcceptNeeded` → `VerificationService.checksWaitForAccept`); no board card moves.
- **A run in progress** finishes with the list it started with. The verdict records the list that ran
  (`ranList`), also when it changed between the gate's plan and the start.
- **Emptied list.** Nothing is left to run: the queued run ends and the gate goes on as for a project that
  declares no checks. A file that cannot be read (half edited) leaves waiting runs as they are.
- **Working builders.** oIDE remembers the checks each launched builder's prompt lists (`gateChecksAtLaunch`).
  After a save or an accept, one whose prompt says something else gets an `oide-notice` (`notice: 'checks'`,
  [agent-supervisor](agent-supervisor.md#overlap-notices)) with the new names and commands: in its turn when
  it works, with its next message when it is idle (never woken). A change of a timeout only tells nobody.
- Telemetry: `checks_list_changed` ([telemetry](telemetry.md)).

### Not caused by this branch: the base comparison

On 2026-12-02, 8 cards ended "Gate failed after 3 rounds" in an hour on timeouts and EPERM in files none
of them touched; main failed the same checks. In all 24 rounds the builder answered "I changed nothing,
the failures are not caused by this branch", and the gate ran the same checks again on the same tree.
Telling the branch's failures from the base's is the gate's job, not the builder's. Code:
`apps/desktop/src/main/services/base-checks.ts` (`BaseChecksService`) and `verification.ts`.

- **The base run.** When gate checks fail (after the [flaky rerun](#flaky-checks-one-rerun-before-a-send-back)),
  the same checks run once on the branch's **base**: `git merge-base HEAD <baseRef>` in the agent's
  worktree (the commit it starts from, or the main it last merged in). They run in a throwaway detached
  worktree (`<userData>/base-checks/<project>/<sha>`, `git worktree add --detach`), after the project's
  `.oide/setup` (or, without one, the lockfile install below), and the folder is removed afterwards. Trusted projects and the accepted list only, from
  the main checkout, like every check run. Each command waits while the CPU is busy, as a gate check run
  does (`machine`, at most 15 minutes). While it runs the state stays `checking` with the reason
  "Some checks failed. oIDE runs them on main too, to tell this branch's failures from main's."
- **One base run at a time, cached.** At most one base run in the app; others wait their turn. Results are
  kept in memory per base commit, check list hash and check (500 at most), and a request for a check that
  another request is already running waits for that run: 8 agents on the same main cost one base run. A
  check passes on the base when it exits 0 and fails there when it exits otherwise with no sign of load.
  A timeout, output with only load symptoms (EPERM, a test timeout, a worker that could not start: the
  same rules as [Overloaded machine](#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm), read in the runner's failure report only when it printed one), or a base run that could not run at all (the
  worktree, the setup) is "unknown": the failure counts as the branch's, as before. A tool or module that
  is not installed in the base worktree (exit 127, "command not found", "Cannot find module", pnpm's
  "node_modules missing") is "unknown" too. So is a type error that only says types or modules are not
  installed (TS2688, TS2307 on a package, not on a relative `./x`) when no other code failure is left, and
  any output with pnpm's node_modules-missing warning, whatever else it says: that is not main failing
  (a base worktree without `node_modules` once held Autopilot on a `TS2688` for `deno`).
  "unknown" is never kept (the next request tries again), and "failing" only for 30 minutes
  (`FAILING_TTL_MS`). A check with [`rerunFiles`](#rerun-only-the-failing-test-files-rerunfiles) whose
  first try on the base fails (not a timeout) runs the failing test files its fresh report names once more,
  one at a time, as gate and landing checks do (with Settings › Agents › Rerun a failed check once on): the
  answer comes from that rerun, so one flaky or load-timed-out test on main passes there instead of giving
  "unknown" or "failing", and a fixer card's excerpt is the file that fails again. No usable report (or no
  file in it): the first try's answer, no whole-check rerun. Base worktrees a quit or a crash left behind are removed at startup
  (`BaseChecksService.sweep`, then `git worktree prune`).
- **Dependencies in the base worktree.** The project's `.oide/setup` runs first when it has one. Without
  one, oIDE runs the install line for the lockfile at the base commit's root (`default-setup.ts`, the first
  match wins): `pnpm-lock.yaml` → `pnpm install --frozen-lockfile --prefer-offline`, `package-lock.json` →
  `npm ci`, `yarn.lock` → `yarn install --immutable` with a `.yarnrc.yml` (Yarn 2+) else
  `yarn install --frozen-lockfile`, `bun.lock` / `bun.lockb` → `bun install --frozen-lockfile`. None of
  them rewrites the lockfile. It runs exactly like a declared setup (30-minute timeout, waits for the CPU;
  when it fails every check is "unknown" with why `setup`) and counts as one; `main.log` notes at debug
  which lockfile chose it, never the output. `"installDependencies": false` in `.oide/config.json` turns
  it off. A new agent worktree gets the same install when no `.oide/setup` is declared
  ([agent-supervisor](agent-supervisor.md)), so both sides of the comparison start with dependencies. With no setup at all (no `.oide/setup`, no lockfile, or the install off), only a recognisable
  code failure (an assertion, a type error, lint errors) counts as main failing (otherwise why
  `no_setup`), so a project that installs nothing there never parks the branch's own failures.
- **Per check, not per test.** The comparison is per declared check. When main fails one test of `Test` and
  the branch breaks another test of the same suite, the whole check fails on main, the work ends
  `base-failing`, and the builder hears about its own regression only when main is fixed and the gate runs
  again. Splitting a project's checks finer narrows this.
- **Every failed check fails on the base too** → the gate ends `base-failing` (`checks: base-failing`,
  `base: { sha, failing }` with the check names). Nothing goes to the builder, no round is used
  (`maxRounds` is untouched), and the agent waits as "Main fails this check too" with an in-app note (no
  desktop notification: it waits for main, not for you). Its board card stays in progress. It counts
  neither under Needs you nor towards Autopilot's review limit, and a PR fix is left to the user.
- **Order with the machine and the line alarm.** A run that failed because of the machine is retried first (no
  base run). The base comparison comes next; failures that are the branch's own then go through the line
  alarm (the same test files failing in other agents) before anything is sent back.
- **Some fail on the base too** → only the branch's go back, as a normal round; the message names the
  others ("These checks fail there too, so they are not yours to fix") and the state carries `base`.
- **A no-change answer.** When the builder answers a check-failure round and the worktree fingerprint is
  the one the failures were sent on (kept in the state as `sent`, so this holds across a restart), the gate does not run the same checks again and does not count the
  round (round − 1). The base decides: all fail there → `base-failing`; otherwise the gate hands over
  ("The agent changed nothing after the failed checks were sent back, and <checks> pass on main. Over to
  you.", or "oIDE could not run <checks> on main" for those the base could not tell), never another
  identical round.
- **Coming back.** `base-failing` work is watched like Verified work ([below](#re-verify-on-its-own-when-verified-work-changes)):
  when its worktree changes (main merged in by [keep current](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent),
  or a person's merge), the gate runs again from the checks with the round count it had, at most once per
  fingerprint. Verified then is news ("ready for review"); `base-failing` again stays quiet. It also carries
  `mainRetry` (cause `base-failing`), so when main moves it is merged in and checked again like other
  [Gate failed work that was not the branch's](#gate-failed-work-comes-back-when-main-moves), even with
  Keep branches current off; that retry asks the new base again rather than taking "the same checks fail" as
  an answer. When an agent's base is an older commit and main's tip already passes what failed there
  (`onTipPasses`), that retry starts at once. A no-change answer that hands over comes back the same way
  (cause `no-change`). A look at work already `base-failing` writes no new `not_branch` flow event: the
  builder was not involved.
- **A fixer of a failing main** ([autopilot › Fix main on its own](autopilot.md#fix-main-on-its-own), `autopilot.mainFix`)
  has no base comparison (`VerificationOptions.fixesMain`): its failed checks are always its own and go back to
  it, so it never ends `base-failing`; for that card the failing check must pass on its branch. A no-change
  answer hands it over saying so.
- **For the fixer card.** A base run keeps, in memory only, the first 4 KB of the failing part of a check's
  output (`failingExcerpt`: from the test runner's failure report when it printed one, so the failing tests
  are named first, else from the line before the first assertion or error; colours and control characters
  removed) until the fixer card takes it (`takeExcerpt`, once; at most 20 kept), and the last commit each check
  passed on (`lastPassing`), for the merges listed on the card. Nothing else of the output is kept.
- **After a merge.** Any merge into main (local landing's `onMerged`, the Merge button or a PR merged on the
  forge through `archiveMerged`) has a project that holds fetch its default branch and look at the tip at once
  (`lookNow`), so a fix ends the hold without waiting for the debounce or the 90-second look.
- **What main fails.** `BaseChecksService` keeps, per project, the declared checks that fail on the tip of
  the project's default branch. A failure on an agent's base is first run on that tip (the base may be an
  old commit main has fixed since), and only the tip's answer is recorded; a base on another branch (a
  release or stacked branch) records nothing. When the base **is** the tip, its answer is recorded before
  `compare` returns, so the hold exists by the time the gate publishes `base-failing` (Autopilot, turned on at
  that moment, never starts a card in between); an older base asks the tip in the background, not awaited by
  the gate, since that may run the checks again. **The tip** is the newer of the local branch and
  `origin/<branch>` when one contains the other (`tipOf`): a fix merged on GitHub counts once fetched,
  although the local `main` stays behind until someone pulls; a fix committed locally counts before it is
  pushed; when the two went apart, the record's own ref is the tip. After each background fetch round, and
  (debounced, 3 seconds) when the project folder changes or Autopilot evaluates, it looks at the tip again:
  a new tip, or a record older than 30 minutes, runs those checks once more; passing there clears the
  record. **While a project holds**, it also fetches only that project's default branch
  (`GitService.fetchBranch`: `git fetch origin +refs/heads/<b>:refs/remotes/origin/<b>`, trusted projects
  with a remote, online) and looks again every 90 seconds (`HOLD_LOOK_MS`), whatever Settings › Agents ›
  fetch interval says, also when it is 0; so a fix that lands on `origin/main` only ends the hold within
  about two minutes plus the checks' run. The timer runs only while some project holds. **Check main
  again** (the hold's action in the status bar and on the board's Autopilot line, `autopilot.checkMain`,
  `BaseChecksService.checkNow`) fetches, drops the kept answer for the tip (a fix outside git: a tool
  installed, `.oide/setup` fixed, a lock released), runs the record's checks at once and keeps what they
  say; the hold ends when they pass, and Autopilot evaluates at once. While it runs the button reads
  "Checking main…"; a toast says what the checks said ("Main still fails Build on abc1234", "oIDE could not
  run Build on main: …"). A second click joins the running one. A record
  names only what failed on the commit it names: on a new tip every check of the record is asked again, and
  one the new tip gives no answer for (the setup failed in the base worktree, a busy machine, a missing tool)
  is dropped too, so a fix on main ends the hold without a restart (the gate records it again if main still
  fails). On the same tip an unanswered look keeps the record for another 30 minutes rather than running on
  every look, and is counted: twice in a row (a timed look and Check main again, say), the hold's tooltip
  says "oIDE could not run Build on main: <why>" (the setup failed, a tool is not installed, it timed out,
  the machine was busy, no `.oide/setup`, the worktree could not be made: `MainUnknownWhy`), so a person
  knows the hold is about the machine, not the code. A hold's start and end are written to `main.log` at
  info: project, ref (and the ref the tip came from when it is the other one), commit, check names, and
  why it ended (`passing` on the same tip, `tip_moved`, `list_changed`); never the output. A check list that is no longer accepted clears it. A base command whose shell has ended while
  something it left running (a build server, a daemon) still holds its output pipes ends 5 seconds later
  (`runShellCommand`), so such a run can no longer block every later base run. While it is set, Autopilot holds new starts for that project
  ([autopilot](autopilot.md#the-governor-hard-rule-6), Settings › Agents › Autopilot › Hold starts while
  main fails a check, on by default). Only ids, commits and check names are kept, never output.

### Re-verify on its own when Verified work changes

Work changes after Verified all the time: main merged into the branch, a conflict resolved, a person's
small edit. Landing and auto-merge rightly refuse "Changed since verified" work, so the gate checks it
again by itself instead of waiting for a click or a new submit:

- **Trigger.** A Verified agent that is idle (`ready-for-review` or `done`; not paused, rate-limited,
  resolving conflicts or with a PR fix on its way) whose worktree fingerprint no longer matches the
  verified one. oIDE looks once the worktree has been quiet for 30 seconds (`REVERIFY_DELAY_MS`): every
  change the checkout watcher sees (`GitService.onCheckoutChange` → `noteWorkChanged`) restarts the wait;
  a summary whose status or diff moved, and every Verified agent after a restart, schedule a look too.
- **Once per fingerprint.** The gate remembers the fingerprints it started on by itself (per agent, in
  memory) and never starts on the same one twice, so checks that touch the worktree cannot loop.
- **Same gate, from step 1.** Checks, then the reviewer when it is on. A failure goes back to the
  builder as a normal round (round 1 of `maxRounds`); its fix is submitted and gated as usual.
- **Main merged in cleanly keeps the review.** When the only change is a merge of main with no conflict
  and the branch's own diff against the merge base unchanged (`onlyBaseMergedIn` in
  `packages/git/src/base-merge.ts`: HEAD is a merge whose first parent is the verified tree and whose
  second is on the agent's base branch; `git merge-tree --write-tree` reproduces HEAD's tree with no
  conflict; nothing uncommitted; the diff against the merge base is the same, line numbers and blob ids
  aside), passing checks are enough: the reviewer does not run, its earlier pass is kept, and the state
  says "Reviewed before main was merged in." Without a reviewer pass to keep, or when the checks did not
  run, the reviewer runs as usual.
- **A merge with resolved conflicts gets a resolution review.** When main did not merge cleanly but the
  merge commit differs from what `git merge-tree --write-tree` writes (markers and all) only inside the
  conflicted hunks (`resolvedBaseMerge` in `packages/git/src/base-merge.ts`: same parents rule as above, every
  other file, mode and auto-merged line exactly as git merged it, only line-by-line conflicts), the gate's
  reviewer reviews the resolution, not the whole branch. This holds on a submit too (agents merge main right
  before they submit), whenever the builder's last verdict passed at the merge's first parent. The reviewer's
  first message (`resolutionGoal` in `services/reviewer.ts`) quotes each conflicted hunk: the branch's side,
  the common ancestor (zdiff3), main's side and the result, with the brief "Check that the resolution keeps
  both sides' intent; the feature was reviewed before". It answers no acceptance criteria (the verdict
  carries over the feature review's answers) and gets no screenshots. Checks run in full. On a pass the
  verdict (`ReviewVerdict.resolution`), the gate state, Review and the tile tip say "Resolution reviewed (2
  files); feature reviewed at 1a2b3c4" (`resolutionLine`); in a chain of merges the commit stays the one the
  last full review saw. Any change outside a conflicted hunk, a binary, submodule, modify/delete or rename
  conflict, a last verdict that failed, a person's Request a review, or a resolution over 60,000 characters
  (`RESOLUTION_MAX_CHARS`) gets a full review.
- **Quiet when it passes.** No new submit, so Verified again fires no new "ready for review" notice;
  landing (below) may open or update the PR as on any Verified. A failure warns as usual. While it runs
  the state's `reason` says "The work changed after it was verified, so oIDE checks it again."
- **Hard rule 6.** Nothing starts while the agent's Claude Code account is rate-limited (it looks again
  in 5 minutes); a re-verify never starts a reviewer turn under a limit (it hands over instead), and a
  send-back follows the ordinary plan-limit rule below. A check run uses no plan.
- A re-verify does not count as a submission in the Flow numbers (no `gate_*` flow event).
- **Keep branches current** ([git-worktrees](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent),
  ADR 0038 amendment) is the usual source of "main merged in cleanly": with the setting on, oIDE merges
  main into waiting branches itself, this re-verify keeps them Verified, and a PR branch is pushed once
  Verified again. When main conflicts, the gate sends the conflicts as a round of its own (`fixing:
  'conflicts'`, "Resolving conflicts with main", round 1 of `maxRounds`); with the gate off they are
  offered in Review (Ask to resolve). Work that lands on its own (`landsOnItsOwn`: Merge into main, or Pull request
  with auto-merge, and an Autopilot agent or one on an Autopilot board) gets this conflict round with the setting off
  too ([ADR 0038 amendment 2026-12-09](../../adr/0038-landing-policy.md#amendment-2026-12-09-work-that-lands-on-its-own-never-waits-on-conflicts)).
  `conflictRoundWhy` says why a round was not sent (`rate_limit`, `budget`, `gate`, `busy`, `status`,
  `conflict_mark`, `resume_blocked`, `send_failed`, or `off` when the gate does not apply); GitService keeps that on
  "Conflicts with main" (`baseConflict.held`) and tries a reason that clears again on its next round, at most
  `maxRounds` times per commit of main, so a refused send is never stuck in silence.

### Merge-only re-verify: one line, no notice

Agents are told to merge main before they submit, and Keep branches current merges it for them, so most
passes after the first Verified only say "merged main, resolved two table rows, still Verified". The gate
tells those apart:

- **What counts.** A gate (a submit, a conflict round, or a re-verify on its own) that ends Verified on
  work that was Verified before it (`Gate.since`: the earlier fingerprint, from the state or, when a
  person's message, Ask to resolve, Pause or Stop cleared the state since, from `lastVerified`, kept per
  agent in `ui_state` as `gate:verified:<agent id>` so it survives a restart; a gate that was checking
  when oIDE quit gets it back too) and whose only change since is
  main merged in (`mergedInOnly` in `packages/git/src/base-merge.ts`): walking HEAD's first parents back
  to a commit with the earlier tree, every commit on the way is a merge whose second parent is on the
  agent's base branch (or `origin/<base>`); nothing is uncommitted; and the branch's own changes against
  the base are the same before and after (`changedLinesKey`: each file's added and removed lines, context,
  positions and blob ids aside). Conflicts resolved by keeping both sides keep them the same; a conflict
  resolved by rewriting the branch's lines, or any edit made in a merge, does not. A resolution that only
  moves the branch's lines within the same function or section (its row after a section main added)
  still counts (see "Where lines sit" below): accepted, because only the wording changes, the checks and
  the reviewer still run. Looser than
  `onlyBaseMergedIn` (which keeps a reviewer's pass, so it allows no conflict): this one only decides how
  much oIDE says. The conflicted files come from `git merge-tree --write-tree --name-only` per merge.
- **Never after a send-back.** A gate that sent checks or review findings back to the agent
  (`Gate.sentBack`) is never merge-only: the fix changed the work. A first submit has nothing to compare.
- **Never after the person heard it was not ready.** A gate that ends failed, needs a person or with
  checks missing drops the remembered fingerprint: the next Verified is news ("ready for review ·
  Verified") even when only main was merged in since, as for gate failed work that comes back when main
  moves.
- **Where lines sit.** `changedLinesKey` keeps the function each hunk sits in (git's hunk funcname
  context): a resolution that moves the branch's row below a section main added still counts; one that
  moves a branch line into another function does not.
- **What it does.** The Verified state carries `mergedIn` (`commit`, `merges`, `conflicts`). The gate's
  `notifyReady` says `mergeOnly`, and `AgentsService.notifyGateEnded` stays quiet (`quietGateEnd`), as it
  already did for a re-verify on its own; failures always speak. The card gets one line ([board cards](#board-cards)).
  The checks and the reviewer run as before: this changes what is said, not what is checked.
- Telemetry: `verification_gate.merge_only`.

### Gate failed work comes back when main moves

A gate that failed because of main, not the branch, used to sit at Gate failed until a person asked the
agent to merge main and submit again, although the line knew why it failed and when that changed. Now it
comes back on its own ([ADR 0036 amendment](../../adr/0036-verification-gate.md#amendment-2026-12-02-gate-failed-work-comes-back-when-main-moves)):

- **Only when the failure was not the branch's.** A failed gate keeps `AgentVerification.mainRetry
  { cause, checks, mainSha? }` when its checks failed and **every** check-failure round was answered with
  no change to the work (`cause: 'no-change'`; the fingerprint the checks failed on is the one the next pass
  runs on, or only main was merged in cleanly since, `onlyBaseMergedIn`). A fix turn that ends without a
  submit counts the same way. Two more causes come from the [overloaded machine](#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm) steps: `environment`
  when the machine retries are used up (every run failed because of the machine), and `line` when the work
  is held for the line alarm (the same test files failed in two or more agents); their reasons end "oIDE
  checks it again on its own when main moves." The schema also takes `base-failing`, for a step that
  learns the base fails too. A round that changed the work, a review send-back, or a
  send-back that never reached the agent leaves no `mainRetry`: the branch stays Gate failed. The reason
  says so: "… The agent changed nothing, so oIDE checks it again when main moves."
- **Watching main.** The keep-current round (`GitService.keepCurrent`, after each background fetch round
  and after a local Merge) runs `retryGateFailed` for every agent first, **whatever the Keep branches
  current setting**: an idle (`ready-for-review` / `done`) waiting branch agent with `mainRetry`, whose
  branch does not yet contain the head of what it lands on, and that head is not one the gate already
  tried (`VerificationService.wantsMainRetry`).
- **Merge, then the gate.** The head is merged in by the same code as Keep branches current
  ([git-worktrees](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent): `git merge-tree`
  first, then `git merge --no-ff` in the agent's push queue; never a rebase, never a push here, never over
  uncommitted work), then `retryOnMainMoved(agentId, sha)` starts the gate at step 1 (`trigger: main_moved`,
  round 0 of a fresh `maxRounds`). While it checks, the state says "Main moved, so oIDE checks this work
  again." The card gets one oIDE comment: "Main moved (<sha7>): checking again" (`onMainRetry`).
- **Once per head.** The head is kept per agent in memory and on the failed state (`mainRetry.mainSha`), so
  a restart does not try it twice either. While the retry runs, its `checking` / `reviewing` state carries
  the same `mainRetry`, so a restart in the middle goes on as a retry (`recover()`: the checks run again with
  the same "same checks" rule); a retry that waited for its reviewer is set failed with `mainRetry.again`.
- **Same checks fail again.** When only checks that failed before fail again, main is still red: the gate
  ends failed again with `mainRetry.mainSha` set, sends nothing to the builder, and raises no notice
  ("Main moved (<sha7>), but the same checks still fail. oIDE checks it again when main moves."). A
  different failure goes back to the builder as round 1, as on any submit.
- **Verified.** Fires the ordinary "ready for review · Verified" notice (the person last heard it failed),
  and landing acts on it as on any Verified; a PR branch that got main merged in is pushed once Verified.
- **Conflict.** Nothing merged; "Conflicts with main" with Ask to resolve, as today, and that head is not
  tried again. Under Autopilot (the agent carries `autopilot`), for work that lands on its own (`landsOnItsOwn`), or
  with Keep branches current on, the gate sends the conflicts itself as a round (`conflictRound`, within `maxRounds`). `conflictRound` refuses
  while the agent carries `mergeConflict`; a mark left by a turn that ended without a submit (or one older
  than 6 hours after a restart) is dropped by `GitService` first ([PR auto-fix](git-worktrees.md#pr-auto-fix)),
  so the round runs again. A turn that ended without a submit puts "Conflicts with main" back for the same
  commit: the next round is for the next main head, never the same conflicts again.
- **Hard rule 6.** No agent turn on a rate-limited account. While the agent's account is limited the
  retry waits (`wantsMainRetry` says no, so the head is neither merged nor used up) and goes ahead at the
  first round after the limit resets. Keep branches current leaves such an agent to its retry (it never
  merges a branch whose failed state carries `mainRetry`), so the head is not merged in unchecked while the
  retry waits. A limit that starts during the retry refuses the reviewer turn or the
  send-back as usual (`runPass`, `mayAsk`), but the failure is still not the branch's: it ends failed with
  `mainRetry { again: true }` and no `mainSha` ("… oIDE checks it again on its own once the limit has
  reset."), and the next round starts the gate again on the head the branch already has, with no new merge.
- A card over its budget ([autopilot](autopilot.md#budget-per-card), `budgetHeld`) is not retried until the person's
  Continue.
- A person's message, Stop, Pause or a new submit clears the failed state and with it `mainRetry`. A main
  that only moves in the project folder without a fetch round or a local Merge is seen at the next round.
- Code: `VerificationService.wantsMainRetry` / `retryOnMainMoved` / `noteMainTried`,
  `GitService.retryGateFailed` (wired in `core.ts` as `git.gateRetry`). Tests: `verification.test.ts`
  ("gate failed work comes back when main moves") and `keep-current.test.ts` (real repositories: a failed
  agent merged up and Verified with the setting off, once per head; own failures untouched; conflicts).

<a id="gate-batches"></a><a id="gate-batches-decided-not-yet-wired-in"></a>
### Gate batches

[ADR 0050](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md). Instead of one full run per
submission, the gate may check several waiting submissions together on one tree: their pinned commits stacked onto
what they land on (as a [local landing batch](#local-landing-a-merge-queue-for-verified-work) does). For each member, "checks passed" then means they
passed on a tree that holds its pinned commit, main and the other members; a failure goes to a builder only once it is
pinned on that member alone; landing still checks the final tree. Never batched: fixers of a failing main, diffs that
touch [paths that always need a person](human-paths.md) or that the package.json rule flags, members that conflict
when stacked, and [fix rounds](#fix-rounds-rerun-only-the-checks-that-failed) that rerun only the failed checks (they
run alone: a batch runs the whole list).

- **Setting:** `agents.verification.gateBatch[projectId]` (`gateBatchOf`, `gateBatchCap` in
  `packages/protocol/src/settings.ts`): `auto` (cap 6) for every project not listed, or 1..10; 1 turns batching off.
  Settings › Projects › Checks › Check submitted work together ([screen-settings](screen-settings.md)).
- **Planner:** `planGateBatch` in `apps/desktop/src/main/services/gate-batch-plan.ts`, a pure function (no fs, git,
  timers or clock). Same list hash and base only; the size follows the per-member failure rate estimated from the last
  20 outcomes (under 3 % the cap, under 10 % 4, under 20 % 3, else 1; the ADR shows the expected runs per member); a
  free slot is held for more members only while builders work or Autopilot cards are about to start, at most
  min(typical run / 4, 3 min) after the oldest submitted; one waiting run with nothing coming starts alone. Tests:
  `gate-batch-plan.test.ts`.
- <a id="gate-batch-inputs"></a>**What feeds the planner** (`GateBatchService.plan`, `gateSignals` in `gate-batch-signals.ts`, 2026-12-11). The check
  slots, the CPU and Max running are shared by the whole computer, so the inputs are too:

  | Input | From |
  | --- | --- |
  | `buildersWorking` | The supervisor's agents of the project on a turn (`starting`, `running`, `needs-permission`), in a worktree of their own; not reviewers, archived agents or agents in the project or an artifact folder. |
  | `cardsEligible` | `AutopilotService.current()` (what `status()` answers, without a new look): the `eligible` cards of every board with Autopilot on that works in the project, plus its started agents still queued (`running` beyond the builders at work). Only boards whose cards may start soon count: not paused, no hold but `no_slot` (it covers the one start a minute; `gate_reserve`, a slot kept for a gate's next turn, does not count); while main fails, only its fixer. |
  | `agentSlots` | Max running, less the agents running on any account or CLI (`Supervisor.runningCount`), less the cards of **other** projects about to start. The project's cards count only up to this many. So another project's cards never make this one wait; they make its own cards less likely to come soon. |
  | `freeSlots` | Check slots free now (2, or 1 while 2 or more agents are busy, less the runs going). |
  | `typicalRunMs` | The sum of the project's typical check durations (`checks:typical:<projectId>`); unknown until every check has one. |
  | `recent`, `cap` | The last 20 outcomes (`gate-batch:history:<projectId>`) and the setting. |

  **The hold bound.** `{ waitUntil, more }`: a slot is held until the oldest submission + min(typical run / 4, 3 min)
  (3 min when the typical run is unknown), for at most `more` submissions (what is coming, up to the batch size). It ends sooner
  when the batch is full, when nothing is coming any more (looked at every 5 s), or when anyone else can use the slot.
- <a id="slot-order"></a>**Who gets a free slot** (`ChecksService.pump`, `nextUp`, 2026-12-11):
  1. Landing batches (`takeSlot`), as before.
  2. A gate batch that is ready. It holds **one** slot whatever its size.
  3. Single runs (a gate run alone, a person's click), in queue order within a project.

  A gate run's [fast checks](#gate-batches) go right after the landing batches, also while a slot is held: they take
  seconds, batches wait for them, and they cost the project no turn.

  Projects **take turns**: one that had a slot while another project waited comes after those that did not, until each
  had one; batch before single holds among the projects whose turn it is. So two waiting projects alternate, and a
  project whose batches keep coming passes another's single run at most once. Within a project a batch
  goes before its runs that go alone, but not twice in a row. A **held slot** is only left unused: any other run that is
  ready (another project's, or one of the project's own that goes alone) takes it at the next look, at most 5 s
  later (at once when it has just been queued); the CPU check and the 5 s between two gate runs still apply.
- **Status:** `ChecksService.gatePlan(projectId)` is the planner's last decision: `{ state: 'hold', until, more, waiting,
  at }` ("waiting up to 2 min for 2 more submissions", only while a slot is free and held), `{ state: 'batch', size, at }` or
  `{ state: 'alone', at }`. The held runs carry the same bound (`waiting: 'batch'`, `waitingUntil`). Tests for the inputs, the order and the hold: `checks-slots.test.ts`.
- **Running a batch** (`GateBatchService`, `apps/desktop/src/main/services/gate-batch.ts`, wired in `core.ts`). A gate
  run is a `submit` run that says whether to rerun failed checks (the gate always does). When one is next in
  its project's queue and a slot is free, `ChecksService` (`readyOf`, `planBatch`) asks the planner with the project's other waiting gate
  runs (not those already marked to run alone). `take`: those runs leave the queue and run as one batch in **one** slot;
  `waitUntil`: the project's gate runs hold the free slot until then ([unless another run is ready](#slot-order));
  `alone`: that run goes on its own as before (a fixer first). One batch at a time per project.
  - **Left out** (they run alone, as before): fixers of a failing main; submissions that `HumanPathsService.verdictFor`
    flags (paths that always need a person, or the package.json rule); a list hash that no longer matches; members
    that conflict when stacked. The rest are stacked onto what they land on, oldest submit first, with
    `GitService.stackForBatch` (leftovers committed, the commit pinned, `git merge-tree`, no checkout): the landing
    target with Merge into main (`landingHead`, the remote's with push on), else the local base branch. Fewer than two
    stacked: everyone runs alone (`too_few`).
  - **Where:** a second `LandingChecksService` with its own folder,
    [`<userData>/gate-batches/<projectId>`](git-worktrees.md#the-gate-batch-worktree), with `all: true` so **every**
    check runs and a failed batch knows each check that failed. Same rules as every gate run: trusted projects, the
    accepted list from the main checkout, `CHECK_RUN_ENV`, wait for the machine, failing test files rerun once
    (`rerunFiles`), `baseAnswer` for load and missing tools. It never runs in an agent's worktree or the project folder.
  - **While it runs**, every member is looked at every 10 s, and at once on a worktree change (`noteWorktreeChanged`)
    or a board change (`noteCardsChanged`): one whose worktree fingerprint moved since it was pinned, that works again,
    stopped or was archived, or whose card closed, stops the batch. That member runs alone next; the others go back to
    the front of the queue and the next pass batches them again without it. A member's own run cancelled (a person in
    Review, the agent working again) cancels it and stops the batch; quit cancels everything. A cancelled run stays
    until the batch has stopped (git work, seconds under load): a new run asked for meanwhile (the agent submits again
    right after a person's message) waits for it to end, instead of being refused and ending `checks-missing`.
  - **Passed:** each member's `checksRun` ends `done` with the batch's rows plus `batch: { id, size, members, sha }`
    (`ChecksRun` in `packages/protocol/src/agent.ts`), `fingerprint` is the member's own worktree fingerprint at pin
    time, and its `<userData>/check-output/<agentId>/` gets the batch's output, so `checks.output` and Review work as
    for a run alone. The gate then goes on exactly as after its own run (`g.checks = 'passed'`, the reviewer or
    Verified).
  - **No answer, or load:** nothing reaches any builder. Every member is marked to run alone (on the entry, so for this
    submission's fingerprint) and goes back to the queue for its own run.
  - **Failed:** see [attribution](#gate-batch-attribution). The gate waits on the same run (`checks.idle`) throughout, so a
    batch that did not pass is never a round. With [Review while the checks wait](#flow) on, each member's reviewer
    works meanwhile.
  - **History:** the last 20 outcomes per project in local state (`gate-batch:history:<projectId>`, `{ size, failed,
    at }`): batches that passed or failed, and gate runs alone that answered (size 1). The planner reads its failure
    rate from them. A stopped batch, one with no answer, one only main's failure broke, and anything a failed batch's hunt
    checks (its parts, and each member's own run, the culprit's included) are not outcomes: the failed batch counts once,
    and its parts were chosen because they hold the failure. Counting them read one culprit in 10 as a 20 % member failure
    rate in a young project, which turned batching off (2026-12-12).
  - **Startup:** `gate-batches/` leftovers are swept like the landing worktrees; a removed project takes its folder.
  - **Measured** (2026-12-11): once per batch, when it is over (`GateBatchDeps.ended`): telemetry `gate_batch { outcome,
    size, runs, check_ms, held_ms }` (outcome `passed`, `culprit_found`, `base_failing`, `together_only`, `fell_back` or
    `cancelled`; `GATE_BATCH_ENDS`), and a `gate_batch` flow event on its first member with `{ size, runs, outcome }`.
    `runs` counts the check runs spent on it: its own, each group's and each member's own run during the hunt (`noteRun`),
    and one run alone per member when it falls back. A failed batch is measured when its hunt is over (a hunt dropped
    because the checks list changed or batching was turned off ends `fell_back`; a restart loses it). Usage › Flow shows
    check runs per submission and the share of batches that failed, per week and per project ([screen-usage](screen-usage.md#flow)).
  - Telemetry: `gate_batch` (above), and `checks_run.fast_first` ([telemetry](telemetry.md)).
  - Tests: `gate-batch.test.ts` (real repositories, GitService, ChecksService, batch worktree, base runs, paths that need
    a person and gate; a fake check command).
- **Fast checks first.** A batch saves most when it rarely fails, and many gate failures are cheap ones (a type error,
  a lint error, a broken wiki link). So a gate run that may join a batch first runs only its **fast** checks, alone in
  its own worktree; only work that passes them joins a batch.
  - **Fast or slow, automatically:** a check is fast when its typical duration (the median of its last passing runs,
    `checks:typical:<projectId>`, `typicalMs` in `check-failures.ts`) is at most **60 s** (`FAST_CHECK_MS`,
    `isFastCheck`, `fastCheckIds`). A check with no typical duration yet (fewer than 3 passing runs) is slow. Nothing new
    in `.oide/checks.json`, so the accepted list hash does not change. For oIDE itself: Typecheck (about 3 s with the
    turbo cache), Lint and Wiki lint (about 5 s) are fast; Test (about 270 s under load) is slow.
  - **When:** `GateBatchService.fastFirst` decides once per run, from the list it waits with: batching on (cap above 1)
    and supported, not a fixer of a failing main, and the list splits into fast and slow checks. No fast check, or
    every check fast (the run alone would be the whole list), or batching off: nothing changes, one run of the whole
    list, as before.
  - **The run alone:** the existing `ChecksService` path with the fast checks only (`checksRun.fastOnly: true`,
    `checks` holds only them), one slot and the usual machine wait. A project's waiting runs take theirs before a batch
    is planned, so the planner sees every run that may join; one running counts as coming (the planner may hold a slot
    for it). A fast check that fails ends the run there and goes through the gate exactly as any failed run: flaky
    rerun, `environment`, the base comparison, the line alarm and a `check-failure` round with its own output. That
    submission never joins a batch, and its failure is not in the planner's history (it never reached a batch).
  - **Passing:** the run goes back to the front of the queue with its rows kept as `checksRun.pre` and the whole list
    pending, to be batched. **The batch still runs the whole list**: fast checks on the stacked tree are cheap and catch
    cross-branch breaks (a type one member removes and another uses). A passed batch's members keep `pre` beside the
    batch's rows, so Review can say "Typecheck, Lint passed alone; Test passed together with 2 others". A member that
    runs alone after all (left out, a failed batch) runs the whole list and drops `pre`.
  - Tests: `check-failures.test.ts` (fast or slow), `gate-batch.test.ts` › fast checks first (a fast check failing on
    a marker file never joins a batch; a break only on the merged tree is caught by the batch; `gateBatch` 1 runs the
    whole list).
- <a id="gate-batch-attribution"></a>**Attribution: which member broke a failed batch**
  ([ADR 0050 amendment](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md#amendment-2026-12-11-finding-the-culprit)).
  `GateBatchService` keeps a `Hunt` per failed batch; what to check next is `BatchHunt` (`gate-batch-hunt.ts`, pure).
  **Nothing ever reaches a builder from a run with more than one submission on its tree**: a `check-failure` is built only
  from a member's own ordinary run in its own worktree. In this order:
  1. **Main.** The batch's failed checks run on the commit it was stacked onto (`BaseChecksService.compare` with `sha`,
     cached per commit, in the batch's slot). All fail there too: every member's run ends `done` with the batch's rows and
     `batch.mainFails { sha, checks }`, and the gate ends it `base-failing` (`afterBatch`): no round, nothing sent, main's
     hold applies. Only some do: those are not run again, the others are looked for; a group that passes the rest then ends
     `base-failing`, and the culprit's message names them as main's. Main gave no answer: looked for, like the branch's own.
     A member that is cancelled or changes meanwhile ends at once: the others are batched again without it, and wait for
     the same run on main.
  2. **Suspects.** Members are ranked by how many failing test files (`rerunFiles` report, else `failingTestFiles`)
     their changed files touch (`GitService.changedFilesOf`): the test itself or the source beside it. When exactly one
     member touches any, it is checked alone first.
  3. **Halves.** The first half of the group known to fail is checked, stacked on the same commit, the checks that
     failed first, stopping at the first failure. It passes: its members are `checks: passed` and go on to the reviewer,
     and the other half is split at once (it must hold the failure; no run is spent on saying so). It fails: that half is
     split. One member alone is its own run, and when that fails it gets the normal `check-failure` round
     (`afterFailedChecks`: base comparison and line alarm as ever). Once a failure is pinned on a member, all members
     nothing is known about are checked together in one run.
  4. **Only together.** Every part of a failing group passes: each member passes the gate, its card gets one comment
     naming the checks and the others (not when its own run failed another check), and its fingerprint is kept in
     `gate-batch:apart:<projectId>` so that local landing (`landsAlone`) checks it one at a time while the work stays the same.
  5. **Bound.** At most 2·⌈log2 n⌉ runs (a member's own runs of the search included); then everyone left runs
     alone. Main's run comes on top, unless its answer for that commit is known. One culprit in four takes 2 to 4 runs,
     so at most 5 with main's (the culprit is the second member of the first half).
  - Each step is a run of its own in `ChecksService`'s queue: the members go back to its front, `plan` gives out the next
    group before any new batch (a fixer of a failing main still goes first), and `waits` holds the others of the hunt.
  - **No answer for a part** (load, a timeout, a failed setup): its members' runs end with `environment` and `batch`, and
    the gate tries again later (`retryLater`, no round). The other members are still judged.
  - A member whose work changed, or whose run was cancelled, leaves the search; the others are checked together, not
    blamed. So does one edited while it waited, when its own run then passes: that says nothing about the batch. A
    changed checks list, or batches turned off, ends the search and the members are planned anew. In memory: after a
    restart the gates run their checks again.
  - A member's own run is on its branch as it is. If that is behind main and only breaks with newer main, the batch fails
    and the run alone passes: it reads as "only together", and landing's check on the final tree finds it.
  - Tests: `gate-batch-hunt.test.ts` (every culprit set, the bound), `gate-batch.test.ts` (run order, messages, main),
    and the [gate batches soak](testing.md#gate-batches-soak) (many agents, random culprits, a restart, invariants).
- **What people see.** It travels on `checksRun`, set by `ChecksService` and worded in one place
  (`packages/protocol/src/gate-batch.ts`):
  - `waiting: 'batch'` and `waitingUntil` while the planner holds the slot; `together` (the members) while a group is
    checked, from the batcher's `onGroup` hook once it is stacked; `failedBatch { id, members, sha, culprits }` from the
    moment the search for the member that broke it starts (not for a batch only main's failure broke), kept through the runs that look for the culprit and on the run that answers. A part of a
    failed batch that fails too keeps the first one's `failedBatch`.
  - A run of one member alone that fails with `failedBatch` set pins nothing by itself. The gate says whose failure it
    is once it ran the failed checks on main (`settleFailure` → `failedBatch.failure`): `own` (a check of its own passes
    on main and no line alarm), `main` (`base-failing`) or `unknown`. Only `own` puts the member in `culprits` on every
    member's run, so one that passed can name whose failure it was. Until then Review says oIDE is finding out, and the
    card gets no line.
  - A run that gave no answer (load, a quit, or the gate had not said whose failure it was) hands its `failedBatch` to
    the gate's next run of the same submission, which runs alone (`unansweredBatch`).
  - Shown on the [Wall tile](screen-wall.md), in [Review](screen-review.md#checks-oide-ran), in the
    [status bar](desktop-shell.md) ("Checks · 3 together · 2 waiting") and as one line per batch on each member's
    [board card](kanban-boards.md).
- A passed batch's answer is [reused at landing](#checked-trees).

### State

`AgentSummary.verification` (`AgentVerification`), set through `Supervisor.setVerification` by main
only:

| Field | Meaning |
| --- | --- |
| `state` | `checking`, `reviewing`, `fixing` (failures sent back, waiting for the next submit), `verified`, `failed` (over to the user), `needs-person` (every step passed, but the work touches [paths that always need a person](human-paths.md): never Verified), `checks-missing` (the project declares checks but none ran: never Verified, [above](#checks-did-not-run-checks-missing)), `base-failing` (the failed checks fail on main too: [not caused by this branch](#not-caused-by-this-branch-the-base-comparison)) |
| `round`, `maxRounds` | send-backs in a row so far (0 on the first pass), and the bound in force |
| `checks` | `pending`, `running`, `passed`, `failed`, `skipped`, `base-failing` |
| `reviewer` | `off`, `pending`, `running`, `pass`, `fail`, `no_verdict`, `skipped` |
| `fixing` | while `fixing`: `checks` or `review` |
| `reason` | why a step was skipped or the gate failed; written by oIDE, no repository text |
| `missing` | `checks-missing` only: `not-accepted`, `unreadable`, `off` or `not-run` |
| `firstAccept` | with `not-accepted`: no list of the project was ever accepted here ([first time or changed](#first-time-or-changed)) |
| `fingerprint` | `verified`, `base-failing` and `checks-missing` |
| `base` | `{ sha, failing }`: the merge-base the failed checks ran on and the names of those that fail there too (`base-failing`, or a send-back where some did) |
| `mainRetry` | on `failed` (and `base-failing`), only when the failure was not the branch's: `cause` (`no-change`, `environment`, `line`, `base-failing`), the failed check ids, `mainSha` (the head it was last tried on) and `again` (a plan limit or a restart stopped the retry: try the same head again); on a retry's `checking` / `reviewing`, the failure it checks again ([comes back when main moves](#gate-failed-work-comes-back-when-main-moves)) |
| `line` | held for a [line alarm](#overloaded-machine-capacity-before-a-run-retries-and-the-line-alarm): `{ id, agents, files }`; on `failed`, and on the `checking` of Run their checks again |
| `producedBy` | what produced the verdict: oIDE version, checks list, reviewer CLI ([below](#what-produced-the-verdict-producedby)) |
| `startedAt`, `finishedAt` | times |

IPC: `verification.changed { agentId }` → `{ changed }` ("Changed since verified": the worktree's
fingerprint differs from the one recorded; the gate then [checks it again on its own](#re-verify-on-its-own-when-verified-work)). **`VerificationService.isVerified()` (state `verified` and
unchanged worktree) is what any other feature must use** to ask whether work is verified; never read
`state` alone.

### What produced the verdict (`producedBy`)

When a verdict looks wrong ("Verified · checks skipped" where checks were expected), a person must be able
to tell what produced it, and after an oIDE update or a change to the checks list, old and new verdicts
must not look the same. So every gate pass records `AgentVerification.producedBy` (`GateProducedBy` in
`packages/protocol/src/agent.ts`), written by main only:

| Field | Meaning |
| --- | --- |
| `oide` | the oIDE version that ran the gate (`app.getVersion()`, `unknown` when it is not a version) |
| `checksList.hash` | sha256 of the checks list the gate read (`checksHash`, the same hash a person accepts) |
| `checksList.source` | `checkout` (the project's main checkout, its working tree) or `default-branch` (the default branch's commit, when the checkout has no `.oide/checks.json`; `checks.forProject` → `fromRef`) |
| `checksList.accepted` | whether that list was accepted on this machine when the gate read it |
| `reviewer.cli`, `reviewer.version` | the CLI the reviewer ran on (`ReviewEnded.provider`; a fallback review: the CLI that gave the verdict) and the version oIDE detected for it (`--version`, `shortCliVersion`), when known. `reviewer.kept`: the earlier pass was kept (no `cli` when that pass predates this field) |

- Set at step 1 of each pass, from `checks.planned` (`checksPlan` returns the list it planned from).
  `checksList` is absent when the project declares no checks, and when the declared list could not be read
  (`missing: 'unreadable'`): then no list was read, and the empty list's hash, "accepted", would name a list
  that never existed.
- `reviewer` is set only when a reviewer gave the pass a verdict (pass, or findings sent back); off, skipped,
  no verdict and an error leave it out.
- A re-verify that keeps the review (main merged in cleanly, or checks run on work verified without them)
  records the earlier reviewer with `kept: true`, with this oIDE's version and list. A kept pass from before
  oIDE recorded its reviewer has no `cli`.
- One line, `gateProducedByLine`: "oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3"; a list
  read from the default branch says "(accepted, from the default branch)"; no list: "no checks list read";
  no reviewer: "no reviewer"; a kept review: "reviewer Codex 1.3 (earlier pass kept)", or "reviewer not
  recorded (earlier pass kept)". The hash shows its first 6 characters (`CHECKS_HASH_SHOWN`).
- Shown under the verdict in [Review](screen-review.md#verification) (the whole hash, the source and the
  reviewer on hover), and at the end of the [card's gate comment](#board-cards).
- Gate-end flow events keep the version and the first 12 characters of the hash, so
  [Usage › Flow](screen-usage.md#flow) splits yield by both and filters by version ([below](#flow-numbers)).
- Verdicts from before this field have none, and show no line.

### The bound and the hand-over

- At most `maxRounds` send-backs in a row (default 3, 1 to 5). The next failure ends the gate as
  `failed` with a warning toast ("<title> still fails its checks after 3 rounds. Over to you."; for
  the reviewer "still has review findings after 3 rounds") and nothing more is sent.
- The count resets when the user sends the agent a message.
- A fix turn that ends without a new submit → `failed` ("ended its turn without submitting again").
  A question from the agent clears the gate. oIDE quitting during a step: on restart `recover()` runs
  the checks again for a gate that was `checking` (a check run is not an agent turn; the pass starts over
  at the round it was in, and the held "ready for review" fires when it ends). A step that needs an agent
  turn (`reviewing`, or a PR fix the agent had already submitted again), or a gate whose agent is not idle
  after the restart, is set `failed` with a reason (a send-back the agent was still fixing carries on
  when it submits).
- The gate says `checking` (`checks: pending`, nothing run yet) the moment it takes a submit
  (`noteSubmitted`), before the turn ends and before its pass gets ready (pre-flight, the worktree fingerprint,
  the checks plan: seconds when git is slow). That state replaces whatever the earlier submit left (Verified,
  failed, a send-back's `fixing`, whose `sent` it keeps), and it is what a restart in that moment finds:
  `recover()` runs the gate again instead of leaving the work "ready for review" with no checks. An agent
  still in the turn that submitted is resumed at start before `recover()`: its gate waits until it is idle
  again (back to its submitted review), never handed over. It is cleared when the gate lets go of the
  submit before its pass (the turn stops or errors, a question, Settings turn the gate off: "ready for
  review" as without the gate).

### The user takes over

A user message (`agents.send`), Stop, Pause, Send feedback and Ask to resolve conflicts call
`noteUserAction`: the running step (checks and reviewer) is cancelled and the gate state clears.
Archiving or removing the agent forgets it. The gate waits while the agent is working, paused,
rate-limited or resolving merge conflicts.

### Hard rule 6: plan limits

A round is a new turn oIDE asks for with a message, queued under Max running like any message; it is
never a retry. When a send-back is due and the agent, or its Claude Code account (`accountLimited`),
is rate-limited, the gate fails with that reason and sends nothing; it never resumes a rate-limited
agent. A blocked resume fails the gate with the blocker.

### Where it does not apply

Untrusted project, agent in the project folder, artifact agent (including retrieval agents), reviewer
agents, or both Settings switches off (`applies()`). Those behave exactly as before.

### Settings

Settings › Agents › "Verify work before review": `agents.verification = { checks (default true),
reviewer (default false: it uses the plan), maxRounds (1 to 5, default 3), reviewerModel?,
rerunFailedChecks (default true: "Rerun a failed check once", disabled while checks are off),
rerunOnlyFailed (default true: "After a fix, rerun only the checks that failed", disabled while checks are off),
reviewWhileChecking (default false: "Review while the checks wait", disabled while checks or the reviewer are off) }`. Local
settings only: nothing in a repository (`.oide/config.json`, `.oide/checks.json`) can switch the gate
off or change its bound. The screen notes beside the reviewer switch that the "Adversarial review"
technique does a similar job inside the builder's own session (not independent, see ADR 0034).

### PR auto-fix interplay

A builder with an open PR that submits a CI or conflict fix: `GitService` asks `prPush(agentId, kind)` and
pushes only once the gate is `verified`, or when the gate does not apply to the agent. A `failed` gate
leaves the push to the user (warning toast). While the gate works, auto-fix does not send a new PR
problem to the agent (it asks `prPush(agentId)`, the strict answer). See [screen-wall](screen-wall.md#verification-gate).

For an Autopilot agent, a conflicting PR held back while the gate works is said once per PR head
("… the verification gate is still working on Agent A. oIDE sends it the conflicts once the gate is
done.") and shown in Review; the conflicts go at the first lookup after the gate is done
([PR auto-fix](git-worktrees.md#pr-auto-fix)).

A **conflict fix** does not wait for the reviewer ([ADR 0036](../../adr/0036-verification-gate.md),
amendment of 2026-12-02): once the gate's checks passed (or the project declares none) and the reviewer
step is what is left, `prPush(agentId, 'conflicts')` answers `push`. A conflicting PR blocks its merge
and its CI, and the reviewer waits for a free slot under Max running, often behind Autopilot's own
agents, while main moves on (with the reviewer on, Autopilot keeps a slot free for work being checked:
[autopilot › The governor](autopilot.md#the-governor-hard-rule-6), `gate_reserve`). The reviewer still runs; Verified, auto-merge and landing still wait for it.
CI fixes still wait for Verified. Any fix pushed before Verified is first asked `landing.needsPerson`
([human-paths](human-paths.md)): touching paths that always need a person (or a check that cannot answer)
hands it over with a warning ("…changes paths that always need a person, so oIDE did not push it to
PR #N. Over to you.").

### Notifications

With the gate on, "ready for review" fires when the gate ends, not on the first submit:
"<title> is ready for review · Verified", or a warning with the reason when it failed
(`notifyReady`), or "<title>: its checks did not run, so it is not Verified. Over to you." for
`checks-missing`. A changed checks list that waits for acceptance says so once for the project, not once
per agent ([above](#a-changed-checks-list)). When the gate does not apply or has no evidence, it fires on
the submit as before.

### Board cards

A board card linked to the agent follows the gate, not the submit
([kanban-boards](kanban-boards.md#cards-follow-their-agents)): it stays in progress while the gate is
`checking`, `reviewing` or `fixing` (and while a submit waits for the gate to start), and moves to in
review once, when the gate ends `verified`, `failed`, `needs-person` or `checks-missing`. The oIDE comment leads with the
outcome (`gateLine` in `services/board-follow.ts`): "Verified · checks 4/4 · reviewer pass", "Gate
failed after 3 rounds: <reason>", "Needs a person: touches .github/workflows/ci.yml", "Checks did not
run: <reason>". "Verified · checks skipped" only appears for a project that declares no checks. The comment
ends with what produced the verdict (`gateProducedBy`, [above](#what-produced-the-verdict-producedby)),
after the agent's quoted summary: "Verdict by oIDE 0.42.1 · checks list a1b2c3 (accepted) · reviewer Codex 1.3.". Work that
touches [paths that always need a person](human-paths.md) names them with every outcome, not only a pass:
"Gate failed · needs a person: .oide/checks.json. The checks were cancelled before they finished." (and
"Checks did not run · needs a person: …"), so failed work merged by hand never lands a guarded path
unseen. Every gate end (`fail`, `finishMissing`, not only `finishPass`) waits for main's check of the
paths (`pathsChecked` → `HumanPathsService.verdictFor`) before it publishes, so the summary carries
`needsPerson` when the comment is written; the answer only changes the outcome on a pass. A gate that
steps aside (nothing to verify) or does not apply: the card moves on the submit, as before. A gate the
user cancels (a message, Stop, Pause) leaves the card in progress until the next submit.

A gate that ends Verified with only main merged in since the work was last Verified
([merge-only](#merge-only-re-verify-one-line-no-notice)) posts one line instead of the agent's summary:
"Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4". A re-verify on
its own posts one line when main was merged in ("Main merged in …") or when it did not end Verified
("Checked again after the work changed · <outcome>"); Verified again after a person's edit adds nothing. The card panel
pins the latest of these gate lines above the comments. A [pre-flight](#pre-flight-conflicts-with-main-before-the-checks)
that sends the conflicts with main before the checks posts "Conflicts with main before checks: sent to the agent".

### UI

- Wall ([screen-wall](screen-wall.md#verification-gate)): badges Checking, In review, Fixing checks /
  Fixing review findings, Verified, Gate failed, and "Checks did not run: merge main" (or "Checks list
  changed: accept it", "Checks not accepted yet: accept them", "Checks file unreadable", "Checks did not run: turned off", by `missing`); while
  checking or reviewing the tile counts under Running, a failed gate and checks that did not run under
  Needs you (a project's changed list once, with its banner).
- Review ([screen-review](screen-review.md#verification)): the Verification block with the steps, the
  round, "Verified · <time>" or the reason, and "Changed since verified".
- Settings ([screen-settings](screen-settings.md)): "Verify work before review".
- One-time teaching tips ([design-system › Current tips](design-system.md#current-tips)) explain each
  state the first time it appears: on the tile's gate badge `wall.verifying`, `wall.gate-fixing`,
  `wall.verified`, `wall.gate-failed` (names the user's Needs you key) and `wall.needs-person`; in
  Review `review.changed-since-verified`; on the Focus composer `wall.gate-cancelled` once a message
  stopped a running gate. They hang off `AgentSummary.verification`, so with the gate off none shows.

### What Verified means, and what it does not

- Every step that ran passed, on this worktree as it was when the gate finished.
- It is evidence, not proof. Checks measure only what the project's checks measure; a reviewer can be
  wrong or misled by the text it reads; the agent wrote the code that is checked.
- **Nothing merges because of it.** Merge stays the user's decision. The PR auto-fix push waits for
  Verified, and, only when the user switched it on, landing opens the PR (below, ADR 0038).
- It does not replace reading the diff, or CI.

### Evidence: screenshots of the running app

[ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md). For work on a user interface the gate carries pictures, not only a verdict. An agent with a
local dev server running calls `mcp__oide__capture_page { url, width?, height?, fullPage?, caption? }`
(loopback only; oIDE renders it in a hidden, sandboxed window with its own session; desktop only),
looks at the image it gets back, and passes the screens that show its change to `submit_for_review` as
`evidence: [{ id, caption }]` (at most 10). The oIDE contract asks for this when the task changes what a
user sees and a local dev server can run (only where the tool is offered).

The page renders at the size asked for (default 1280x800) whatever the display: Windows shrinks a new
window to fit the screen (`enableLargerThanScreen` is macOS only), so the capture window is resized to
the requested content size right after it is created, which Windows does not clamp. The CI runners have
small displays (1024x768 on Windows), and `e2e/evidence.spec.ts` checks the 1280x800 size there.

- Review shows them under the checks ([screen-review](screen-review.md#evidence)); the Wall tile says
  "3 screenshots".
- The reviewer agent gets them as images on its first message (`ReviewerService.start`, up to the
  attachment limits: 10 images, 5 MB each, 20 MB in all), the captions numbered in a data block, and the
  rubric line "Do the screenshots show what the goal asks for?". Screenshots that are gone or too large
  are left out, and the message says how many.
- Main refuses an evidence id the agent did not capture. Images live in the agent's folder in app data
  and go with it. Security: [security](security.md#capture-window-screenshots-of-the-running-app).
- **Against the design.** When the card the agent builds links designs
  ([kanban-boards](kanban-boards.md#designs)), the contract adds a line (`designCaptureContract`,
  `packages/agent-core/src/args.ts`): capture the pages that implement them at the widths the design is
  laid out for (its desktop width, and 390 when it has a phone layout) and caption each screenshot with
  the design page it matches. Main resolves the card's designs at every launch (`linkedDesigns`,
  `DesignCompareService.forBuilder`). A person's Start an agent links the agent to its card only after
  it starts, so until then the card its own goal names (`cardRefOfGoal`: the `board_read` line
  `goalForCard` writes, on a board of its project) stands in; that only words the prompt, and Review goes
  by the linked card alone. Review then shows each screenshot beside the design rendered at its
  width ([screen-review](screen-review.md#compare-with-design)).
- **The reviewer checks the built screens against the design** (ADR 0034, amendment of the same name). See
  [below](#the-design-check).

### The design check

When the reviewed card links designs, the independent reviewer compares the builder's screenshots with them
before a person looks, and the verdict carries a `design` section.

- **What the reviewer is shown.** `ReviewerService.start` asks `designs(builderId, shots, limits)` (core.ts:
  `DesignCompareService.forReview`, `services/design-compare.ts`) for the card's available designs (the same
  rule as Compare with design: linked on the agent's card, a design the board's project may see). For each
  design and each screenshot it renders the page the caption names (`pageFromCaption`, now in
  `packages/protocol/src/evidence.ts`; else the entry) at that screenshot's CSS width, once per design, page and
  width, in the hidden window `artifact_capture` uses. The renders follow the screenshots on the first message
  as images (`design-1.png` …), within what the screenshots left of the attachment limits (10 images, 20 MB);
  a render that fails is left out. The message lists them in a `<data label="Design renders">` block ("3.
  Settings design, page pages/settings.html, beside screenshot 1"; the title is data), asks for layout,
  hierarchy, colour and missing or added elements, and says to ignore placeholder content and data. The
  rubric gains "Do the screenshots match the design?" and step 3 asks for `design`.
- **The contract** (`reviewerContract`, `packages/agent-core/src/args.ts`; the Codex recorder's
  `REVIEW_CONTRACT` mirrors it) has one line for it: compare, ignore placeholder content, answer `design` with
  `result` and concrete `findings` ("The primary button is outlined in the design, filled in the build").
- **The answer.** `submit_verdict` takes `design: { result: matches | minor | mismatch, findings: string[] }`
  (at most 30, 2000 characters each: `REVIEW_LIMITS.designFindings`, `designFinding`). A review that attached
  renders refuses a verdict without it, and a `mismatch` without findings, with the reason
  (`designAnswerProblem`); the reviewer calls again. A design answer nobody asked for is ignored.
- **The verdict.** `ReviewVerdict.design` (`ReviewDesignVerdict`): the reviewer's `result` and `findings` with
  `designs` (renders shown); `not_checked` with `reason: no_evidence` when the builder handed over no
  screenshots, or `not_rendered` when no design rendered. Not checked is never a failure. A card without a
  design (and a resolution review) has no design section. `mismatch` counts as a failed criterion:
  `normalizeVerdict` makes the verdict `fail`, and `submit_verdict` says "recorded as fail because it has a
  design mismatch". `minor` keeps a pass.
- **Sent back.** Send feedback and the gate's send-back (`sendReviewFeedback`) put the differences after the
  unmet criteria, once: "The built screens do not match the design linked on the card (from the review;
  ignore placeholder content and data):" then "- <finding>" (`UserMessage` review-feedback `design`,
  `toStreamJson`). The verdict is then marked `designSent`; the transcript shows "Review feedback (1 design
  difference, N comments)", and Send feedback is enabled by an unsent mismatch alone ("Send 2 design
  differences to agent").
- A fix submitted without new screenshots is reviewed again and its design is Not checked: no evidence, so
  the gate can end Verified on it. The builder's contract asks for fresh screenshots of a changed screen.
- Review shows the design verdict under the reviewer verdict ([screen-review](screen-review.md#design-check)).
- Tests: `services/reviewer.test.ts` (images and question, required answer, mismatch fails, Not checked),
  `services/design-compare.test.ts` (`forReview`), `test/integration/reviewer-design.test.ts` (fake-claude
  `build-with-evidence` builder and `reviewer-design` reviewer through the real services: the render follows
  the screenshot, a mismatch goes back to the builder in the gate, no evidence gives Not checked, a card
  without a design adds no images).
- Telemetry: `reviewer_design_verdict { result: matches | minor | mismatch | not_checked }`, once per verdict
  with a design section ([telemetry](telemetry.md)).

### Telemetry

`verification_gate { outcome: verified | failed | cancelled | needs_person | base_failing, rounds, checks: none | passed | failed,
reviewer: off | pass | fail | no_verdict, trigger: submit | changed | restart | main_moved | line_rerun, review_kept, base_failing }` once per
gate that ends (`trigger`: what started it, `main_moved` for gate failed work that came back, `line_rerun` for Run their checks again; `review_kept`: only main was merged in cleanly and the
reviewer's earlier pass was kept; `base_failing`: a failed check failed on main too), and the setting keys
`agents.verification.reviewer`, `agents.verification.maxRounds`, `agents.verification.rerunFailedChecks`,
`agents.verification.rerunOnlyFailed` and `agents.verification.reviewWhileChecking` ([telemetry](telemetry.md)). `review_agent_run.parallel`: the review started
while the checks still waited. `checks_run.flaky` counts the checks that passed only on the rerun; `checks_run.file_reruns` the checks
rerun by their failing test files only; `checks_run.carried` the checks a fix round did not run again. Never
titles, check names, commands, output, findings or paths. `page_captured { outcome, source }` per capture and
`review_agent_run.evidence` (how many screenshots the reviewer was shown); never a URL, caption or image.
`review_design_compare_opened { mode }` when a person compares a screenshot with the linked design.
`gate_preflight { outcome, when, stopped? }` per look of work that lands on its own ([pre-flight](#pre-flight-conflicts-with-main-before-the-checks)).

### Flow numbers

Every gate that ends Verified, needs-person or handed over also writes a local `gate_verified` /
`gate_needs_person` / `gate_failed` flow event with its exact round count (`VerificationOptions.onEnded`); a cancelled gate
writes none, nor does a re-verify of changed Verified work (`trigger: changed`, not a submission) or gate failed work brought back when main moved (`trigger: main_moved`) or by a person (`line_rerun`). The Usage screen's Flow section turns them into first-pass yield and fix rounds
([screen-usage](screen-usage.md#flow)). A checks run with flaky checks writes `checks_flaky` (`value`: how
many; `ChecksServiceOptions.onFlaky`), shown as flaky checks per week. Each round on failures not caused
by the branch writes `not_branch` (`VerificationOptions.onNotBranch`): a gate that ended `base-failing`
(a round the old gate would have spent) and a check-failure round the builder answered with no change;
the Usage screen shows them as "Rounds on failures not caused by the branch per week". A `base-failing`
end writes no `gate_*` event; the gate that runs again once main is merged in does (`afterBase`). Never sent.

Gate ends also keep what produced them (migration 10, `flow_events.oide_version` and `checks_list`: the
oIDE version and the first 12 characters of the checks-list hash; never a path or a name). Usage › Flow
then shows first-pass yield **by oIDE version** and **by checks list**, and an **oIDE version** filter
(`usage.stats { range, oideVersion }`): only the gate ends that version ran count, and only the agents it
gated, so a change in yield after an update or a list change is visible. Gate ends from before have
neither and show as "Not recorded".

What happens after Verified is measured too when the landing queue merges the work: [landing time](#landing-time).

## How work lands: one choice per project

[ADR 0038 amendment "One choice per project"](../../adr/0038-landing-policy.md#amendment-2026-12-02-one-choice-per-project)
(card "Choose how a project lands work"). Settings › Projects › **How work lands**, for each trusted project:

| Mode | `agents.landing.mode[projectId]` | What oIDE does once work is Verified |
| --- | --- | --- |
| Manual (default) | `manual` (or absent) | Nothing: you open the pull request or merge from Review. |
| Pull request | `pull_request` | Opens the pull request, or pushes to the open one ([below](#landing-open-the-pull-request-once-verified)). "Ask the forge to merge verified pull requests" (method, guard, hold while main is red) sits under it. |
| Merge into main | `merge_main` | No pull request: the [local merge queue](#local-landing-a-merge-queue-for-verified-work) merges it into main once the project's checks pass on main merged in, and pushes ("And push main", under it). |

- **Local only.** Kept in oIDE's settings by project id (`landingModeOf(settings, projectId)` in
  `@oide/protocol`); never read from `.oide/`, a board or anything in the repository
  (`test/security/landing-mode.test.ts`). One value per project, so the two landing paths are never both on.
- **Main enforces it** (`planLanding` in `handlers/settings.ts`): any mode but Manual needs a trusted
  project; "Merge into main" needs declared checks ("Declare checks first: oIDE merges only after they pass.";
  the option is disabled in Settings too) and, the first time for a project, a native confirmation that oIDE
  merges Verified work into main (and pushes it, with push on), with no pull request (`localmerge-confirmed:<projectId>`).
  Turned on while the checks are not accepted here, the accept question follows at once, after the mode is saved
  (`askChecksForMergeMain`, every time the mode goes on): declining it keeps the mode, and nothing lands until they are
  accepted ([orchestrator](orchestrator.md#every-command-oide_commands-and-oide_invoke)).
  After that first time, every change that makes "And push main" take effect asks "Also push main in … after each
  merge?": push turned on under Merge into main, or Merge into main chosen again with push on, in the same change or
  saved before. Declined, nothing of the change is saved. Other settings can be saved while a question is open, so after the
  last yes main plans the change again: when it now needs a question that was not asked in those words (push was saved
  meanwhile), it is refused as `conflict` ("The settings changed meanwhile, so nothing was saved. Try again."). This holds
  for every question of `settings.update` and `settings.saveCustomModel` (`confirmExecSettings`). Push saved under another mode does nothing and asks nothing
  until then; Merge into main again with push off, push off and Manual ask nothing. The switches from before (`openPr: 'verified'`,
  `localMerge.*.on: true`) are refused, so nothing gets around these rules.
- **Migration.** Once, at startup (`migrateLandingModes`, core): a project with the local merge queue on starts on
  Merge into main (its "and push" as it was); one without it, while the global "Open pull requests on their own"
  was on, starts on Pull request; every other project on Manual. The old switches are then turned off, so a
  project opened later starts on Manual and no project changes behaviour on upgrade. A forge auto-merge switch
  left on under Manual keeps asking for the pull requests a person opens (as before) and stays visible there so it
  can be turned off (`forgeAutoMergeOn`); under Merge into main it never applies.
- **Shown in** the Autopilot readiness checklist (Landing station: "Manual: …", "Pull request: …", "Merge into
  main: …"; [autopilot](autopilot.md)) and Review's summary panel, under the buttons ("Will land as a pull
  request", "Will merge into main once checks pass"; nothing under Manual; "Needs a person: oIDE will not land it
  on its own." for such work).
- **Builders' prompt.** Under Merge into main a builder is not asked for a pull request draft (`prContract` left out,
  `SettingsProvider.prDraft`, [agent-supervisor](agent-supervisor.md)); a change of mode reaches an agent at its next launch.
  In every mode it is told to write Conventional Commits when the project uses them (`conventionalCommits`): a merge puts
  its own commits on main.
- **Telemetry.** `landing_mode_changed { mode }` and the setting key `agents.landing.mode` ([telemetry](telemetry.md)).
- **Tests.** `settings.test.ts` (mode, migration), `test/security/landing-mode.test.ts`,
  `ProjectLanding.test.tsx`, `readiness.test.ts`, `SummaryPanel.test.tsx`, `local-landing.test.ts`.

## Landing: open the pull request once Verified

[ADR 0038](../../adr/0038-landing-policy.md) (landing policy: what oIDE may publish on its own). The
third Autopilot station ([software-factory-gap](software-factory-gap.md)): a card goes from approved
to an open PR with CI running, with no click.

- **Setting.** Settings › Projects › How work lands › **Pull request** (`agents.landing.mode[projectId] =
  'pull_request'`; [above](#how-work-lands-one-choice-per-project)). Local only; no repository file can choose
  it. When it is chosen but idle (both gate steps off, or no `gh`), Settings says why in one line.
- **When.** `VerificationService.finishPass` calls `onVerified(agentId)` right after it publishes
  `verified` (never on `failed`, `needs-person`, a send-back or a gate that stepped aside). Core wires it
  to `GitService.autoOpenPr(agent)` (Merge into main pokes the merge queue instead), which checks in order: the
  project's mode is Pull request; a trusted project; a branch
  agent with its own existing worktree, not working, paused or resolving conflicts, verification
  `verified`; no path that always needs a person (`HumanPathsService.verdictFor`); the worktree still
  matches the verified fingerprint (`VerificationService.isVerified`); `gh` and a remote
  (`prAvailable`, silently idle otherwise); the fingerprint not handled before (`landing:<agentId>` in
  `ui_state`, the last 20). It also skips an agent with a PR fix in flight (PR auto-fix pushes that,
  above) and a PR a person closed or that merged.
- **What.** No PR: `openPr` (the button's path: commit leftovers, push without rebase or force-push,
  create with the agent's draft or the template, under `serialPush`); the PR gets `openedBy: 'oide'`,
  an info toast "Opened PR #12 for <title> (verified)" with View, and an oIDE comment (author `oide`)
  on the board card the agent is linked to. An open PR that lacks work: `pushToPr` ("Pushed <title>'s
  verified work to PR #12"). An open PR that has it all: nothing.
- **Only the verified work.** Inside the push queue (`serialPush`), right before anything is committed
  or pushed, landing checks again that the agent is not working and that the worktree's content
  fingerprint (`worktreeFingerprint`) still equals the verified one; a fingerprint that cannot be
  computed counts as changed (fails closed). Changed work is not published and not marked handled. A
  Verified that arrives while a landing is in flight is looked at once it ends. The toast's View is
  offered only for a URL main's external-link allow-list accepts. Tracked, so shutdown waits for it.
- **Failure.** One warning toast with gh's reason; the fingerprint was recorded before acting, so it is
  not tried again. Open PR stays.
- **CI on the landed PR.** A failed check that never ran (no runner picked it up) or was cancelled
  because another job failed is not a result about the code: it wakes nobody, the PR gets one oIDE
  comment and the tile says "did not run"; the builder hears only of code failures
  ([CI that did not run](autopilot.md#ci-that-did-not-run-no-runner-knock-on-cancels)). Auto-merge still
  waits: CI did not pass.
- **Telemetry.** `pr_auto_opened { outcome: opened | pushed | failed }`, setting key
  `agents.landing.mode` ([telemetry](telemetry.md)).
- **Tests.** `services/git.test.ts` (describe "GitService PR auto-open", real repositories and the gh
  fakes), `services/verification.test.ts` (landing), `settings.test.ts`, `Settings.test.tsx`,
  `Review.test.tsx`, `PrLink.test.tsx`, `stores/ui.test.tsx`, `supervisor.test.ts` (`openedBy` kept).

## Local landing: a merge queue for Verified work

[ADR 0038](../../adr/0038-landing-policy.md#local-landing-a-merge-queue-for-verified-work) amendment
(2026-12-02, approved by the project's owner: merge and push). For repositories that land work with oIDE's
own **Merge** and a push instead of a forge (oIDE's own: main is a row of `Merge oide/… (…)` commits).

- **Setting.** Settings › Projects › How work lands › **Merge into main** (`agents.landing.mode[projectId] =
  'merge_main'`; [above](#how-work-lands-one-choice-per-project)), with "And push main" under it
  (`agents.landing.localMerge[projectId].push`, on when the mode is chosen) and "Check up to N Verified changes
  together" (`agents.landing.batch[projectId]`, 1 to 10, default 4; `landingBatchOf`; [batches](#landing-batches)). Local only, trusted projects with
  declared checks only. Main asks in a native dialog the first time it is chosen for a project
  (`localmerge-confirmed:<projectId>` in `ui_state`) and every time push takes effect later (turned on, or this mode chosen again with push on). Landing does not also open
  pull requests for that project (`onVerified` in core pokes the queue instead of `autoOpenPr`), and the forge's
  auto-merge does not apply there.
- **Service.** `LocalLandingService` (`apps/desktop/src/main/services/local-landing.ts`), event-driven (agent
  summaries whose status, gate state or fingerprint moved, `onVerified`, settings, trust, a change in the
  project folder) with a 60 s safety tick. Per project, oldest Verified first (first seen Verified), several together
  when they can be ([batches](#landing-batches)), else one agent at a time:
  0. the project declares checks and they are accepted on this computer (`hasChecks`; else the queue holds,
     `no_checks`): "checks pass" means the project's own checks pass on the merged tree, run by oIDE;
  1. who may enter: a branch agent in its own worktree, ready for review or done, no conflicts or PR fix,
     verification `verified` and the worktree still that fingerprint, no path that always needs a person, its
     card not in a closed column (Won't do), a base that is a branch (`baseBranchOf`);
  2. the landing target (`GitService.landingTarget`, ADR 0038 amendment 2026-12-10): with "And push main"
     `<remote>/<base>` as last fetched (`branch.<base>.remote`, else `origin`; none: the queue holds, `no_upstream`),
     else the local `refs/heads/<base>` (missing: `main_not_base`, naming the branch). The project folder is **not** on the landing
     path: its local changes, the branch it is on and its own commits hold nothing. With push off the queue holds
     (`main_dirty`, naming the operation and the conflicted files) only while a merge, rebase, revert or cherry-pick is in progress in
     the checkout where `<base>` is checked out (a checkout mid-rebase of `<base>` counts, though its HEAD is detached:
    `checkoutOf` reads `rebase-merge|rebase-apply/head-name`). Git failing to look at the target claims no hold: nothing
    lands that pass and the next look asks again. `push_refused` holds after a refused push, and Pause; `no_identity`
    while git has no name and email to commit with ([below](#landing-no-identity)). Before
     2026-12-10 the main checkout itself had to be on the base branch, clean, not behind and not ahead
     (`main_dirty`, `main_not_base`, `main_behind`, `main_ahead`), with carve-outs for oIDE's repo artifacts and the
     settings it saved; those carve-outs are gone with the rule;
  3. the target not in the branch: `mergeMainIntoBranch` (the target's sha, named `ref`: `main` or `origin/main`), then the gate's `recheck` at once on the merged
     tree (only main merged in cleanly keeps the reviewer's pass, so only the checks run; `mergedMainOnly` now
     also accepts the local base branch, which may be ahead of `origin`). The queue waits for the gate. When
     main brought only what the branch already had (the same edit on both sides), the merge commit leaves the
     worktree's tree, so its fingerprint, as it was: the verified tree is the merged tree, there is no recheck,
     and it goes straight to step 4 (before, the gate published nothing new and the queue warned it "could not
     check" the work again). On that recheck a check that declares `relatedFiles` (Test) runs only the tests related
     to the files either side changed, the others whole ([below](#the-landing-recheck-related-tests-only-relatedfiles)).
     **The re-check goes first and the wait shows** (2026-12-15, after landing merged nothing for 1 h 45 min while a
     re-check queued behind a dozen gate runs of new work): the gate run landing asked for goes to the front of
     `ChecksService`'s queue (`goesFirst`, wired to `LocalLandingService.rechecking`; a Fix main agent's runs too,
     `MainFixService.isFixer`), ahead of runs for new submissions, in the order they came. It still waits for a slot
     and the CPU threshold, but no other gate run starts while it waits for the CPU (not even one past its
     `maxMachineWaitMs`; a person's Run checks, which never waits for the CPU, still may), the gate's `beforeStart` look
     still comes first, and it runs its whole list, never in a gate batch. While the queue waits, the status names
     the agent and since when (`current: { agentId, step: 'checking', since }`), the status bar reads "Landing:
     checking <card> with main merged in (since 22:00) · 4 waiting", main.log gets one info line when the wait starts
     ("Landing waits on a re-check with main merged in") and one when it ends ("Landing re-check wait ended", with how
     it ended and `after_ms`), and after `HOLD_NOTIFY_MS` (10 min) with other Verified work waiting a person is told
     once. **A Verified fixer of a failing main does not wait behind another agent's re-check** (`passFixer`): it lands
     at once (the usual target checks and `mayLand`; or it is merged with the target and checked itself, and the queue
     waits on that instead), counted `fixer_passed` and logged once it did (a fixer turned away, its worktree changed
     since it was Verified, is neither, however often the queue looks at it). The re-check it passed is then stale: the queue still waits on it
     (ordinary work keeps its one-at-a-time order), and once it ends Verified on the old target the agent is merged
     with the new target and checked again (step 3: the target must be in the branch before it lands);
  4. Verified again on the merged tree: `GitService.landCommit`, described next.
- **Landing does not go through the project folder** (ADR 0038 amendment 2026-12-10). The merge commit is built
  with git, with no checkout: under the agent's `serialPush`, leftovers are committed (`commitPending`), the branch
  commit is pinned, `beforeMerge` is asked (still the verified fingerprint, the target unchanged and in the branch,
  the setting unchanged), the target is checked to be an ancestor of the pinned commit, then
  `git commit-tree <pinned>^{tree} -p <target> -p <pinned> -m "Merge <branch> (<title>)"`
  (`buildMergeCommit` in `packages/git/src/land.ts`): since the target is already in the branch, the `--no-ff`
  merge's tree **is** the branch's tree, the tree the gate verified, and the commit is read back (tree and parents)
  or nothing lands. Author, committer and message are what the Merge button writes. Then, under
  `serialPush('main:<project>')`, `advanceTarget` moves the target as a fast-forward only:
  - **push on:** `git push <remote> <sha>:refs/heads/<base>`, never forced (`pushCommit`). Rejected as
    non-fast-forward ("fetch first"): the remote moved since the last fetch; that one branch is fetched
    (`fetchBranchOf`), nothing landed, and it is main moving (`remote_moved`): the next pass merges the new target
    into the branch, the gate checks it again, and it lands. Any other refusal (a protected branch, no rights) is
    `push_refused`: nothing landed (no Revert to offer). A non-fast-forward rejection whose fetch shows no move (the
    fetch failed, or `pushurl` is another repository) is neither: it is skipped to retry (backoff, three tries), never
    pushed again at once. `push_refused`: one warning with git's reason, and the project's queue holds
    until the remote's branch moves, "And push main" goes off, a person chooses **Try again** on the board or in Review
    (`landing.retry { projectId }`, `retryPush`: that project's queue runs once, every other one is left alone; refused
    again, it holds again), or resumes landing (every project).
    The checkout of `<base>` (the project folder, or any worktree on it) then **follows, best effort**
    (`followCheckout`): with no merge, rebase, revert or cherry-pick in progress there, `git merge --ff-only <sha>`.
    Git itself refuses when that would overwrite a local change or when local main has commits of its own; oIDE then
    leaves the checkout exactly as it was (never a stash, reset, rebase or commit of a person's files). No hold: the
    status carries `checkoutBehind { branch, commits, why }` and one info toast says it once ("main in the project
    folder is 3 commits behind: your local changes touch files that landed. Pull when ready."; `why`:
    `local_changes`, `local_commits`, `busy`, `other`); later landings go on from the remote tip, and the note goes
    once the checkout caught up (looked at on each pass) or a later landing's checkout followed.
  - **push off:** `<base>` checked out somewhere: fast-forwarded there the same way, and git refusing over local
    changes to files the work changes skips only that agent (`blocked_uncommitted`, `blockedMessage`, tried again
    once those files' state changes); the queue moves on to work that touches other files. Checked out nowhere:
    `git update-ref refs/heads/<base> <sha> <old>` (compare-and-swap; it lost: main moved).
  Running agents hear of it through `onBaseMoved` with the target ref's from and to (`origin/main` with push,
  `main` without), so a sibling's change to their files still reaches them with no merge in any checkout; `landsOn`
  (keep-current, landed notices) names the same target for these projects. Then, as Merge does: archive as merged
  when the branch is an ancestor of the new target sha and the worktree has no local changes (`fullyMerged`),
  `keepCurrent()`, `onMerged`, the merge record (with its `base`), toast and telemetry. The person's **Merge** button
  in Review is unchanged: it merges into the checkout they look at, with auto-stash.
- **When it does not merge.** Failed checks on the merged tree are a normal gate round: the `check-failure` goes
  to the agent (state `fixing`), one info toast says so, and the queue moves on; the agent comes back once it is
  Verified again. A conflict merging main in aborts that merge (the worktree as it was), sets "Conflicts with
  main" (`baseConflict`, target the local base branch at main's HEAD, as keep-current does) and skips the agent
  until its verified fingerprint changes. A gate that does not run again, or a merge git refuses without
  conflicts, is tried again (below).
- **Holds oIDE clears on its own** (2026-12-09, ADR 0038 amendment). Two reasons work stopped landing needed nobody's
  judgement, yet waited for a click (Sync › Pull) or an app restart:
  - **Main only behind its upstream** (2026-12-09, `fastForwardMain`): removed on 2026-12-10. Landing no longer
    needs the project folder current; the checkout following a landing (above) replaces it.
  - **Work skipped for a reason that clears**: git refused to merge main into the branch with an error rather than
    conflicts, git refused the merge into main without conflicts (an `index.lock`, a Windows `EBUSY`), or the gate
    did not start (or stepped aside) with main merged in. The skip (`SkipRecord`) counts tries per (agent,
    fingerprint) and notes the landing target; it is due again once the target moves (`targetHead`, looked at while
    such a skip waits) or after `RETRY_BACKOFF_MS` (15 minutes; the 60 s tick notices), at most `RETRY_MAX` (3) tries, the
    first included. A try that fails shows at once, from the first one on (next bullet), and is logged
    ("Landing will try again"); the third is also said once: "oIDE tried
    3 times to land <title> and stopped: <last error>. Merge it from Review." A retry after the gate did not start
    merges main as it is now into the branch when it moved since (else main is already there) and asks the gate
    again; it never merges into main a tree the gate has not seen, and every way it ends counts a try or waits for
    the gate. Conflicts keep their own rule (above), Needs a person and
    Won't do stay skipped until the work changes. In memory: a restart starts the count again.
- <a id="landing-retries"></a>**Where Verified work is** (2026-12-27, after two Verified agents sat for half an hour with an
  empty queue and no reason). Verified work that may land is always in exactly one place in `LocalLandingProjectStatus`:
  being landed (`current`, `batch`), `queued`, `retrying` (`{ agentId, error, tries, maxTries, nextAt }`: out of the queue
  until `nextAt`, or until main moves) or `stopped` (`{ agentId, why, error, tries? }`, until the work changes or lands;
  `why`: `tries` after the third failure, `conflicts` when a person has to ask the agent to resolve them). `error` is the
  last one in a few words (`shortLandingError`: "index.lock exists"). The status bar, the board's strip and Review's
  landing note show the same line (`landingWaits`): "Try 1 of 3 failed: index.lock exists. Next try 14:35, or when main
  moves", then "oIDE stopped after 3 tries: index.lock exists. Merge it from Review". The status bar and the board put
  the agent's title before it and count the others; their tooltip names each one. Paused, no next try is promised.
- <a id="landing-no-identity"></a>**No git identity holds the queue** (`no_identity`, 2026-12-27). Without a name and email git cannot make
  the merge commit. Once a pass, before anything is merged and before a batch is built, `GitService.identityMissing` asks
  git itself (`git var GIT_AUTHOR_IDENT`, `git var GIT_COMMITTER_IDENT`; `missingIdentity` in `packages/git/src/identity.ts`),
  so an identity from the environment or the repository's config counts. When git says it only in the middle of a step
  (merging main in, landing one agent, building or landing a batch), `isMissingIdentity` recognises it, the matcher new
  project creation uses too, and the same hold starts (`identityFailed`). **It does not count as a try**: the work stays
  queued, a retry keeps its count, and a checked batch is built again without another check (`passedBefore`). Once
  the identity is set, the next look lands the work, with no click; after an error in the middle of a step it is tried
  again at the next tick, never sooner than `IDENTITY_RETRY_MS`, and it stays one hold until a step works. The two
  commands (`localLandingHoldFix`) show in full in the status bar's tooltip, in a row under the board's strip
  (`LandingHoldRow`) and in Review, to run on the computer oIDE runs on, as the user oIDE runs as; the board and Review
  have **Copy commands**, and there is no Show changes: there is nothing to see.
- **A hold says why** (2026-12-09). Verified work sat in In review for hours with nothing but a short status-bar
  phrase to say why. Now the check names the cause (the codes are older than what they mean since 2026-12-10, and stay
  for stored states and telemetry): with `main_dirty` the unfinished operation, the first 5 conflicted paths
  (`LOCAL_LANDING_HOLD_FILES`), how many more, and the worktree when it is not the project folder; with
  `main_not_base` the base branch, which does not exist on this computer.
  `LocalLandingProjectStatus` carries `holdingSince` (ms; a change of reason is the same hold) and `holdingDetail`
  (`{ operation?, folder?, files?, more?, branch? }`), both optional. `LocalLandingService` writes one `info` line to `main.log` when a
  hold starts ("Landing hold started: a merge is unfinished in the project folder, …" `{ project, reason, operation, files, queued }`), when its reason
  or files change ("Landing hold goes on: …" with `was`) and when it ends ("Landing hold ended"
  `{ project, reason, after_ms }`), never once a tick, mirroring the Autopilot hold lines. Telemetry counts it once
  (`local_landing` `held`, with `reason` and a bucketed `queued`). After `HOLD_NOTIFY_MS` (10 minutes) with at least
  one agent waiting, one warning toast says the reason, the files, how many wait and the next step, with **Show
  changes** (Source control on the project, `lib/showChanges.ts`) only for a hold whose actions include it; never again in that hold,
  again only for a new one. Pause is not a hold: nothing is logged or told while paused. The board header's status
  strip ([kanban-boards](kanban-boards.md#ui)) and Review's landing note for a queued agent show the
  same line and the same buttons that fix it (`localLandingHoldActions`): "Landing holds: a merge is unfinished in the project folder, with conflicts in a.ts: finish or abort it ·
  27 waiting". The status bar and Settings › Projects give the same reason (`localLandingHoldDetailText`).
- **Conflicts go to the agent on their own** (2026-12-07; 2026-12-09 for work that lands on its own). For an agent
  under Autopilot, linked to a card on a board with Autopilot on (`landsOnItsOwn`), or with Keep branches current on
  (the rule `retryGateFailed` uses), the queue calls `onConflicts(agentId)`, wired in core to the path keep-current
  uses: `GitService.sendBaseConflict` → `VerificationService.conflictRoundWhy(id, () => git.askToResolve(id, 'keep-current'))` (the rare
  conflict of the final merge into main goes as Merge's own conflicts, `'merge'`, when no `baseConflict` is set).
  It is a gated round: state `fixing` (`conflicts`), round 1 of `maxRounds`; the agent merges main in its
  worktree, resolves, commits and submits; the gate runs; the new fingerprint is Verified, so the skip no longer
  matches and the queue lands it on its next pass with no click. The queue does not wait: it moves on to the next
  agent at once. Toast: "main conflicts with <title>'s branch (files). <title> is resolving it." When the round is
  not sent (the gate off, the account rate-limited, the agent not settled, over its card's budget,
  `conflictRound` now refuses that too, or neither Autopilot nor Keep branches current), the warning toast is as
  before: "… Ask it to resolve the conflicts from Review." A refusal that clears (a rate limit, the gate busy, a stale
  mark) is kept on the conflict (`baseConflict.held`) and the next keep-current round tries the same commit again,
  at most `maxRounds` times ([git-worktrees](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent)).
  Never for untrusted projects (the queue runs only in trusted ones), never while the agent works.
- **After a merge.** The agent is archived as merged (as by the button). An info toast "Merged <title> into
  main (and pushed it) (verified)." offers **Revert this merge** (`landing.revert { mergeId }`): main keeps the
  last 20 merges it made (`local-landing:merges`), so the renderer names one of those, never a commit. Revert is
  built the same way as landing (git 2.40+ and a record that names its `base`): `git merge-tree --write-tree
  --merge-base=<merge> <tip> <merge>^1`, `commit-tree` on the target, advanced as above with the checkout following,
  so a dirty project folder is no obstacle; conflicts refuse and change nothing. Older git or records: the revert
  in the project folder as before (clean checkout required; with push, refused while the branch has commits that are
  not pushed, so a person's own commits never go out with it). A refused push: see above.
- <a id="landing-batches"></a>**Batches** (2026-12-11, [ADR 0038 amendment](../../adr/0038-landing-policy.md#amendment-2026-12-11-batches)).
  With two or more candidates, one run of the checks covers up to N of them. `LocalLandingService.startBatch` takes the
  candidates oldest first: not a fixer of a failing main, not skipped or blocked, not marked `oneByOne` for this
  fingerprint, not found by a [gate batch](#gate-batch-attribution) to fail only together with other work (`landsAlone`), still exactly the verified fingerprint, and nothing `mayLand` refuses (needs a person, card closed,
  pushed elsewhere). `GitService.stackForBatch` merges each onto the one before with no checkout
  ([git-worktrees](git-worktrees.md)); one that conflicts is left out (`oneByOne`). Fewer than two left, or git older
  than 2.38: one at a time.
  - **The check.** `LandingChecksService.check` (`landing-checks.ts`) runs the accepted list once on the last commit, in
    the project's landing worktree. It takes one of the gate's slots (`ChecksService.takeSlot`, before the waiting
    runs), waits for the CPU before each command like a base run, reruns the failing test files of a check with
    `rerunFiles` once, and reads an exit with `baseAnswer` (a timeout, load symptoms, a missing tool or a failed setup
    is `unknown`). It stops at the first check that does not pass. `check-run.ts` holds what the gate's, the base's and
    these runs share.
  - <a id="checked-trees"></a>**Never check the same tree twice** (2026-12-11, `checked-trees.ts`). `git merge-tree` is
    deterministic. So when a gate batch passed, the members' reviewers passed and main has not moved, the landing
    batch that stacks the same members onto the same target gets the same tree, even though its merge commits are
    new. `CheckedTrees` keeps passed whole-list answers keyed by the project, the tree (`git rev-parse <sha>^{tree}`),
    the hash of the accepted checks list (`checksHash`) and a setup hash. The setup hash covers the project's
    `.oide/setup` (read from the main checkout, so not in the tree), whether it installs from the lockfile, and the
    blobs of the lockfiles and `.yarnrc.yml` in that tree.
    - **Writers.** Both `LandingChecksService` instances, the gate batches' (`gate-batch`) and the landing batches'
      (`landing-batch`), record the commit they checked. They record it only when every check of the list ran and
      passed on its first try (`wholePass`). A `flaky` pass, an `unknown` answer (a timeout, the machine, a missing
      tool, a failed setup), a stop at the first failure or a stopped run is never kept.
    - **Readers.** `LocalLandingService.startBatch` asks `passedBefore` for the batch's last commit before it runs
      anything. On a hit the batch has its answer at once: main.log says "Landing: this tree already passed its checks
      (gate batch)", and it lands after the same last look as any passed batch. The single-agent landing recheck (the
      gate's own run once main is merged into a branch) asks too: `ChecksService` looks up a gate run's worktree
      fingerprint, which is the tree id. On a hit the run ends `done` with the kept rows and durations, and each
      check's output says it did not run again. That happens when main is what a gate batch stacked the branch onto,
      for example after the others landed one at a time.
    - **Never reused** after the checks list, the setup or a lockfile changed (another key), when main moved (another
      tree), in another project, or for a fixer of a failing main (core never asks for one, and landing batches
      leave them out anyway).
    - Kept in memory and in local state (`checks:passed-trees`): the last 50 answers, each for 24 h. Only check ids,
      names and durations are kept, never output.
  - **Passed.** `GitService.landBatch`, with every member's push queue held: each is still its pinned commit with
    nothing uncommitted, `batchChanged` finds nothing (fingerprints, `mayLand`, the settings, the target still the one
    the chain was built on), then one push or fast-forward to the last commit. Each member gets its own merge commit,
    archive, merge record and toast ("Merged <title> into main and pushed it (checked together with 2 others).").
  - **Failed, or no answer.** Nothing lands; main.log names the check ("Landing batch did not pass its checks: one at a
    time"); every member is `oneByOne` for its fingerprint and goes steps 3 and 4 on its own. So is work the queue
    already had checked with main merged in. With push off, uncommitted changes in the way of one member do the same.
  - **Meanwhile** `followBatch` looks again on every event: a member that changed, works again or whose card closed
    (`noteWorktreeChanged`, `noteCardsChanged`), or a target that moved, stops the check at once and the next pass
    builds a new batch. `inBatch` (`GitService.inLandingBatch`) keeps keep-current, PR auto-fix and conflict rounds off
    the members. Paused: the answer is kept, and lands on Resume after the same last look.
  - **What Verified means here.** The checks passed on the tree main ends at; the merge commits in between are not
    checked one by one. Each reviewer verdict stands: only main and other Verified work came in, as with re-verify.
  - In memory: a restart drops a running batch and builds it again.
- **UI.** Status bar, next to Autopilot: "Landing · checking <title> with main · 2 waiting" (or merging main
  into, merging, pushing; a batch: "Landing · checking 3 together · 2 waiting", step `batch-checking` with the member
  ids in `batch`), and the Wall tile and Review say "Landing: being checked with main and 2 others"
  (`localLandingBatchLine`); the hold in words, Pause / Resume (`landing.pause`, kept in `ui_state`). IPC:
  `landing.status`, `landing.pause`, `landing.retry`, `landing.revert`; event `landing.changed`.
- **Telemetry.** `local_landing { outcome: merged | pushed | push_failed | checks_failed | conflicts |
  blocked_uncommitted | failed | reverted | held | retried | checkout_followed | checkout_behind | remote_moved |
  fixer_passed | push_retried, gated? }` (`checkout_*` with push on, once per landing; `fast_forwarded` removed 2026-12-10) (`gated` on conflicts only: true when sent to the agent as a round); `local_landing_batch { outcome, size, check_ms, reused }` once per batch (`reused`: the tree's answer was kept, so no check ran); and the setting keys `agents.landing.localMerge` and `agents.landing.batch` ([telemetry](telemetry.md)).
- <a id="landing-time"></a>**Landing time.** `LandingClock` (`landing-clock.ts`) follows every agent in the queue from its first Verified
  to its merge and gives each moment to one state: `waiting` (behind other agents), `holding` (by hold reason;
  Pause and landing turned off meanwhile count as `paused`; work git refused over uncommitted files as
  `main_dirty`), `updating`, `checking` (a batch's check included), `merging`, `pushing`, and `out` (a fix or conflict round, or skipped
  until it is tried again). The parts always add up to the whole. It also counts check runs: the ones the queue
  asked for, and the gate's own after a fix or after Keep branches current merged main in. `onLanded` then puts
  the breakdown on the merge's own `merged` flow event ([storage](storage.md)), shown as
  [Verified to merged](screen-usage.md#verified-to-merged), and sends one bucketed `local_landing_time`. Only
  merges the queue made have one. Known limit: the clock is in memory, so an agent still in the queue when oIDE
  restarts starts again at its latest Verified; time before the queue first looks at an agent counts as the hold
  it finds, else as `waiting`.
- **Relation to "Keep waiting branches current with main"** (`agents.landing.keepCurrent`). That setting keeps
  every waiting branch current after each fetch round and after each local merge, the queue's included. The queue
  does not depend on it: it merges main into the one agent at its head itself (`mergeMainIntoBranch`), right before
  checking it, so the tree it merges is checked on main as it is then. Both take the agent's push queue
  (`serialPush`), so they never merge into one worktree at once; a branch keep-current already brought up to date is
  simply re-verified and then merged by the queue without a second merge of main.
- **Tests.** `services/local-landing.test.ts` (real repositories and a bare origin another clone pushes to. Since
  2026-12-10: push on, an unrelated uncommitted edit (lands, pushed, the checkout fast-forwards and keeps it), an edit
  to a file the work changes (lands, pushed, the checkout untouched, `checkoutBehind`, no hold), the checkout on
  another branch, a local commit on main never pushed, another clone pushing between the build and the push
  (`remote_moved`, merged in, checked again, lands); push off, the checkout on another branch (`update-ref`), an
  overlapping edit (`blocked_uncommitted` for that agent, the next one lands), an operation in progress holds; the
  merge commit's tree, parents and message; the landed notice to a running agent with no merge in the checkout;
  Revert with a dirty project folder, pushed. With a fake git: an `index.lock` merge is tried again after the backoff
  or once the target moves, three failures stop with one toast, conflicts are not retried, a gate that did not start
  again is asked again with the target as it is now merged in first and stops after three tries; real repositories,
  the real GitService and verification gate, checks that read the worktree: two agents land in order with the second
  checked on a tree holding the first; a failing check is a gate round and the queue moves on; nothing for another
  mode, needs-person, Won't do or changed work; a repo board's own changes stay uncommitted, no checks; a refused
  push lands nothing and stops the queue; a pinned commit; Revert; conflicts sent to an Autopilot agent once per
  fingerprint while the queue moves on, the old toast when the hook says no or neither Autopilot nor Keep branches
  current, nothing sent with the gate off, and the full loop: the round is sent, the agent resolves and submits, the
  gate verifies it and the queue merges it with no click), `git.test.ts` (`mergeMainIntoBranch` sets `baseConflict`
  on a real conflict with the worktree unchanged; an add/add conflict kept both sets none), `settings.test.ts`,
  `StatusBar.test.tsx`, `stores/ui.test.tsx`, `ProjectLanding.test.tsx`.

### The landing recheck: related tests only (`relatedFiles`)

Why: the recheck after local landing merges main into Verified work ran the whole list, and Test costs about seven
minutes each time. Of the eight check-failure send-backs that followed a Verified with no new submit (oIDE's own
database, to 2026-12-14), five were a stale `node_modules`, one a flaky test, and two real merge breaks: a missing
property (Typecheck) and a test label main renamed (Test). A typecheck catches most real breaks; Test only needs the
tests that touch code either side changed.

- **When.** The gate's `recheck` of Verified work whose only change since is main merged in cleanly (the same rule
  that keeps the reviewer's pass, `onlyBaseMergedIn`): `mergedMainFiles` (core, `baseMergedInFiles` in
  `packages/git/src/base-merge.ts`) gives the files the branch changed against the merge base and the files main
  changed since the merge base the work was Verified on. Only the gate's first pass: never a submit, a fix round, a
  pass after anything was sent back, or a fixer of a failing main (its failing check must pass whole).
- **What runs.** Every check without `relatedFiles` runs whole (Typecheck, Lint, Build: cached, seconds). A check with
  it runs `relatedFiles.command` once, `{files}` replaced by the union of both sides (sorted, files that no longer exist
  dropped). Both directions are covered: a branch test importing something main changed, and a main test importing
  something the branch changed. It uses the delta rounds' machinery (`carry.kind: 'merged-in'`, `relatedFilesOf`,
  `runRelatedFiles`); its output starts with an `[oIDE]` line naming the files. A failure there gets the usual flaky
  rerun: its failing files when the report names them, else the whole check.
- **The whole check instead** (`apps/desktop/src/main/services/checks-related.ts`, `relatedScope`, then
  `relatedFilesOf`): more than 200 files on both sides together, a lockfile, `.oide/setup` or `.oide/checks.json` on
  either side (`touchesSetup`), a build, test or lint config on either side (`touchesConfig`: `package.json`,
  `tsconfig*.json`, any `*.config.*`, workspace and rc files), a path oIDE would not put into a shell line, a command
  line over 6000 characters (cmd.exe), or no file left in the worktree.
- **Shown.** The row carries `related: { files, why: 'merged-in' }`; Review says "Test · 14 related files (main merged
  in) · 1m 2s" and the card's gate line "Verified · checks 4/4 · Test: 14 related files (main merged in)".
- **Never a whole-list answer.** The run goes alone (`alone: 'related'`, never in a gate batch); `wholePass` is false
  for a related row, so the tree is not kept in `CheckedTrees`; a related row is not carried by a later fix round and
  is not a sample of the check's typical time. Landing still lands on this gate's Verified; the landing batch, when one
  runs, checks the whole list on its stacked tree.
- **Telemetry.** `checks_run.related_files` counts the checks that ran on some changed files only (delta rounds and this
  recheck alike).
- **Tests.** `checks-related.test.ts` (real git, the real ChecksService and gate: Typecheck, Lint and Build whole, Test
  through `relatedFiles` with the union; a lockfile on main, a fixer of main, or an edit of its own runs Test whole;
  the scope rules),
  `base-merge.test.ts` (`baseMergedInFiles`), `handlers/checks.test.ts` (the accept dialog lists every command).
