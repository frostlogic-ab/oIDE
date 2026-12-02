# ADR 0035: Paths that always need a person

- Status: accepted
- Date: 2026-12-01
- Relates to: the Autopilot verification gate (measured checks, reviewer agent, "Verified"), which this
  decision constrains; it was not on `main` yet when this landed.

## Context
Autopilot takes a card a person approved to a verified pull request without that person. Its gate
(measured checks and a reviewer agent) lowers how much a person has to read; it proves nothing. Some
changes must never land without a person whatever the checks and the reviewer say: the files that
define the checks and the agents' own rules (an agent that rewrites the test command passes any
check), and whatever the project names (auth, billing, migrations, a public API).

## Decision
- **Three lists, add-only.** Built in and not stored anywhere: `.oide/**`, `.claude/**`, `.mcp.json`,
  `.agents/**`, `.github/workflows/**` (`BUILTIN_HUMAN_PATHS`). Global: `permissions.humanPaths` in
  Settings. Per project: `humanPaths` in `.oide/config.json`, read from the project's **main
  checkout**, never from an agent's worktree. Patterns starting with `!` (or `#`) are refused by
  Settings and IPC and skipped when read from a repo file, so no list can remove a match.
- **Matching** (`@oide/protocol` `human-paths.ts`): gitignore-style patterns on repo-relative paths,
  case-insensitive. A pattern with no `/` but a trailing one matches at any depth, otherwise it is
  anchored at the root; a matched folder covers everything inside it. Our own matcher (no
  dependency): one-backtrack-point wildcard matching on segments and characters, O(n·m), no regex, so
  a pattern from a repo file cannot make it slow. Paths are folded first (`\` → `/`, `.`/`..`
  resolved, trailing dots and spaces and `:stream` suffixes dropped); a path that leaves the repo, is
  absolute, or holds an 8.3 short name matches on its own as "unusual path". Renames count on both
  sides.
- **Scripts trigger.** A `package.json` whose `scripts` object differs between the merge-base and the
  worktree (canonical JSON, key order ignored) needs a person too: the checks usually run those
  scripts. A new file with scripts, a deleted one, a file that is not JSON, a link or a file over
  1 MB all count.
- **When.** Main checks at every `submit_for_review` of an agent in its own worktree
  (`HumanPathsService`, fed by the supervisor's summaries) over everything the branch changed
  (committed, uncommitted, untracked; paths from `-z` output, never quoted diff headers) and sets
  `AgentSummary.needsPerson: { count, sample (≤5 path + pattern + source), submittedAt }`. A failure
  to read the diff or the project's config sets it as well ("could not be checked").
- **One helper.** `needsPerson(summary)` is what other features call: work it is true for is never
  shown as Verified and is never opened or merged on its own. When the gate lands, a submission that
  passes its checks and review but has `needsPerson` ends in **`needs-person`** instead of `verified`.
- **Where it shows.** The tile says "Needs a person" (amber) and the agent counts under Needs you;
  Review lists the matched files and why; Settings › Permissions edits the global and project lists
  and shows the built-ins read-only. (Amended 2026-12-02, below: with every gate end, not only a pass.)
- **Telemetry.** `needs_person_flagged` with a count bucket and which kinds of rule matched (booleans).
  Never a path or a pattern. When the gate's `verification_gate` event lands it gains the outcome
  `needs_person`.

## Consequences
- A field on `AgentSummary` (not yet inside `verification`, which the gate adds) so the flag works and
  shows before the gate exists; the gate reads it through `needsPerson()`.
- `humanPaths` is a field of `config.json`, as the card asked. Unlike `.oide/checks.json` (ADR 0033),
  an oIDE build older than this one rewrites `config.json` without fields it does not know, so saving
  that file's other settings in an old build would drop the project's list. The built-ins and the
  global list do not have that problem.
- Reviewer agents (ADR 0034) are not checked: they read the builder's branch, and the builder carries
  the flag.
- `sample` items are objects (`path`, `pattern`, `source`) rather than strings, so Review can say why
  each file matched without parsing text.
- Blocking agents from editing these paths stays the permission system's job (SEC-12); this only
  decides who has to read the result. No risk scoring.

## Amendment (2026-12-02): package.json only when it can run code or weaken checks

### Context
The scripts trigger above sent every `scripts` change to a person. Two cards in one session ("Flaky
tests under load" adding `test:stress`, "ADR numbers" adding `adr:new`) ended "Needs a person" only
because they added a script no check runs. Meanwhile a dependency change, which runs package code at
install time, passed. The rule was both too wide and too narrow. Whatever replaces it must keep the
original hole closed: the gate runs the project's checks, which usually call scripts defined in the
very `package.json` the branch can edit.

### Decision
A `package.json` change (any folder; added, deleted or edited) needs a person when it:

- **Changes a dependency field**: `dependencies`, `devDependencies`, `optionalDependencies`,
  `peerDependencies`, `peerDependenciesMeta`, `bundleDependencies`/`bundledDependencies`,
  `dependenciesMeta` (installing runs package code).
- **Changes a package-manager field**: `pnpm`, `overrides`, `resolutions`, `packageManager`,
  `workspaces`, `bin` (a workspace package's `bin` lands on the PATH the scripts run with), `wireit`.
- **Changes a lifecycle script**, one npm or pnpm runs on its own: any name starting `pre` or `post`,
  and `install`, `prepare`, `dependencies`, `publish`, `uninstall`, `version`, `shrinkwrap`,
  `pnpm:devPreinstall`.
- **Changes a script a check reaches.** The commands of the **accepted** `.oide/checks.json` (and
  each check's `rerunFiles.command`), and the project's `setup` line (it runs unattended in every new
  worktree once the branch lands; Review names it "Setup"), read from the main checkout as the checks
  themselves are, are
  split into words; a script is *named* when its name is one of those words (`pnpm test`, `npm t`,
  `yarn lint`, `turbo run typecheck`, `concurrently npm:lint`; `*` in a word matches as a wildcard).
  It is *reached* when a named or reached script's body names it in turn, in any `package.json` of
  the repo, before or after the change. When a reached command runs `turbo`, every task name in the
  repo's `turbo.json`/`turbo.jsonc` counts as named (`dependsOn: ["^build"]` makes `build` part of
  the typecheck). Over-matching is the intent: a word that only looks like a script name still counts.
- **Cannot be followed.** It is not JSON, `scripts` is not an object, the file is a link or over
  1 MB, or the reach cannot be worked out: the project has no accepted check list (untrusted, not
  accepted, unreadable `checks.json`), a reached command builds names at run time (`$`, a backtick,
  `%VAR%`, a `/regex/` script pattern) or runs another task runner (`nx`, `moon`, `rush`, `lage`,
  `ultra`, `wireit`), or the repo holds more `package.json`/`turbo.json` files than oIDE reads
  (2,000 files, 32 MB), holds an unchanged one that is not JSON, or passes a word or script limit
  (20,000 each; never cut short). Then every changed script counts, as before this amendment.

Anything else in `package.json` (a new script no check reaches, `description`, `version`, `exports`,
`type`, `engines`, ...) passes through the gate as normal.

**Built-in paths grow** by the files that change what a check runs without touching `package.json`:
lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `bun.lock`,
`bun.lockb`), package-manager configuration and loaders (`.npmrc`, `.yarnrc`, `.yarnrc.yml`,
`.yarn/`, `.pnp.cjs`, `.pnp.loader.mjs`, `.pnpmfile.cjs`, `.pnpmfile.mjs`, `bunfig.toml`, `.bunfig.toml`,
`pnpm-workspace.yaml`), the other manifest
formats pnpm reads (`package.yaml`, `package.json5`), `turbo.json`/`turbo.jsonc`, and committed
`node_modules/`. All match at any depth.

**Review says which rule applied**, per file: "changes the test:check script used by the Test
check", "changes devDependencies (installing runs package code)", "changes the postinstall script,
which npm or pnpm runs on its own". The match carries a structured `why` (`kind`, the field or
script name, the check name) next to `source: 'package-json'`; `source: 'scripts'` stays readable
for summaries recorded before this change. Telemetry `needs_person_flagged` gains `dependencies`
(a dependency or package-manager field matched); `scripts` covers the script kinds. Never a name.

### Consequences
- Adding a script no check reaches no longer stops Autopilot; changing the script behind a check,
  a lifecycle script, a dependency or a lockfile still does, and now a dependency change does too.
- The reach is computed when the work is submitted, against the check list accepted at that moment.
  A person who later accepts a list that reaches more scripts has already read that list.
- The reach reads every `package.json` and `turbo.json` of the repo: unchanged ones from the
  worktree (the diff proves they equal the base), changed ones on both sides.
- Word splitting rather than a shell parser: it cannot miss a name written plainly, only over-match.
  Scripts a command runs *without* naming them are known by list (`IMPLICIT_SCRIPTS`): `t`, `tst`,
  `it`, `install-test`, `cit`, `sit`, `clean-install-test`, `install-ci-test` give `test`; `restart`
  gives `restart`, `stop` and `start`. Install-time and `pre*`/`post*` scripts are lifecycle scripts,
  caught whatever runs them. A package-manager command that runs a script implicitly and is not on
  this list is a gap: add it to the list (and its test) rather than relying on the splitter.
  Script names are compared without case.

## Amendment 2026-12-02: shown with every gate end

### Context
"Rerun only the failing test files" changed `.oide/checks.json` (built in: `.oide/**`). Its gate ended
"Gate failed: the checks were cancelled before they finished"; the card comment and the Wall said nothing
about the guarded path, because the comment named the paths only on `needs-person` (a pass) and the Wall
badge only on work in `ready-for-review`. It was merged by hand 30 s later and changed the checks list on
main.

### Decision
- Every gate end (`failed`, `checks-missing`, not only a pass) waits for main's check of the paths
  before it publishes, so the summary carries `needsPerson` when the outcome is shown. The answer still
  only changes the outcome of a pass (`needs-person` instead of `verified`); a failed gate stays failed.
- Both states show together: the card comment "Gate failed · needs a person: .oide/checks.json.
  <reason>" ("Checks did not run · needs a person: …"); the Wall's "Gate failed" and "Needs a person"
  badges side by side (also after a fix turn that ended without a submit), the badge's tip naming the
  paths; Review's Verification headline "Gate failed · needs a person" above the list of paths.
- Review's merge confirmation lists the paths whatever the gate said ("Needs a person: this work touches
  a path that always needs one: .oide/checks.json. Read it before you merge.").
- One phrase for the paths everywhere: `needsPersonPathsText` in `@oide/protocol`.

### Consequences
- A failed gate ends a git diff later than before (the check usually finished at the submit already).
- No new telemetry: `needs_person_flagged` already counts every flagged submission whatever its gate
  outcome; the paths themselves are never sent.
