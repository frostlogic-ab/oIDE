# Paths that always need a person

Some changes never land without a person reading them, whatever the measured checks and a reviewer
agent say ([ADR 0035](../../adr/0035-paths-that-always-need-a-person.md)). Part of the Autopilot gate.

## The lists (add-only)

| List | Where | Who edits it |
| --- | --- | --- |
| Built in | `BUILTIN_HUMAN_PATHS` in `@oide/protocol`: `.oide/**`, `.claude/**`, `.mcp.json`, `.agents/**`, `.github/workflows/**`; and what changes a check's commands besides `package.json`: lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `bun.lock`, `bun.lockb`), `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.yarn/`, `.pnp.cjs`, `.pnp.loader.mjs`, `.pnpmfile.cjs`, `.pnpmfile.mjs`, `bunfig.toml`, `.bunfig.toml`, `pnpm-workspace.yaml`, `package.yaml`, `package.json5`, `turbo.json`, `turbo.jsonc`, `node_modules/` (any depth) | nobody (never stored) |
| Global | `permissions.humanPaths` in Settings ([storage](storage.md)) | Settings › Permissions |
| Project | `humanPaths` in `.oide/config.json`, read from the project's main checkout, never the agent's worktree | Settings › Permissions (trusted projects), or the file |

`humanPathRules(global, project)` returns built-ins first, then global, then project. Entries that start
with `!` or `#` are refused by Settings and IPC (`HumanPathPattern`) and skipped when read from a repo
file, so nothing can remove a match. A repo's list applies even to an untrusted project (it can only add).

## Matching

Gitignore-style, case-insensitive, on repo-relative paths (`human-paths.ts`):

- no `/` (or only a trailing one): any depth (`auth.ts`, `migrations/`); otherwise anchored at the root
  (`src/billing/**`, `/auth.ts`);
- `*`, `?`, `[a-z]`, `[!x]`, `**`; a matched folder covers what is inside it;
- `src/billing/**` matches `src/billing/x/y.ts` and `SRC/Billing/a.ts`, not `src/billing-ui/a.ts`.

Paths are folded before matching (`normalizeRepoPath`): `\` → `/`, `.` and `..` resolved, trailing dots
and spaces of a segment and `:stream` suffixes dropped. A path that leaves the repo, is absolute, is
empty or holds an 8.3 short name (`GITHUB~1`) matches as "unusual path". The matcher is a wildcard
walk with one backtrack point (O(n·m), no regex). Renames match on the old path or the new one.

## The package.json rule

Since 2026-12-02 ([ADR 0035 amendment](../../adr/0035-paths-that-always-need-a-person.md)), a changed
`package.json` needs a person only when it can run code or weaken the checks that judge it
(`packageJsonFindings` in `@oide/protocol` `package-json-rule.ts`). One finding per file, with a `why`:

| `why.kind` | When | Review says |
| --- | --- | --- |
| `check-script` | a script the accepted checks reach changed, was added or removed | "changes the test:check script used by the Test check" |
| `lifecycle` | a `pre*`/`post*`, `install`, `prepare`, `dependencies`, `publish`, `version`, `uninstall`, `shrinkwrap` or `pnpm:devPreinstall` script changed | "changes the postinstall script, which npm or pnpm runs on its own" |
| `dependencies` | `dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`, `peerDependenciesMeta`, `bundle(d)Dependencies`, `dependenciesMeta` | "changes devDependencies (installing runs package code)" |
| `package-manager` | `pnpm`, `overrides`, `resolutions`, `packageManager`, `workspaces`, `bin`, `wireit` | "changes overrides (how packages are installed ...)" |
| `unknown-checks` | a script changed and the reach cannot be followed (below) | "changes the x script, and oIDE could not work out which scripts the checks run" |
| `unreadable` | not JSON, not an object, `scripts` not an object, a link, over 1 MB | "it could not be read as JSON" |

Anything else passes: a new script no check reaches (`test:stress`, `adr:new`), `description`,
`version`, `exports`, `engines`. Review shows the most telling reason (the order of the table).

**The reach.** Main takes the commands of the project's **accepted** `.oide/checks.json` (main
checkout; each check's `command` and `rerunFiles.command`, plus the `setup` line of `.oide/config.json`,
which runs in every new worktree once the branch lands: Review calls it the Setup check) and splits them into words (blanks, quotes,
shell operators, `=` and `,`; `npm:lint` also gives `lint`; lower case). Commands that run a script without naming it give that
script (`IMPLICIT_SCRIPTS`): `t`, `tst`, `it`, `install-test`, `cit`, `sit`, `clean-install-test` and
`install-ci-test` give `test`, `restart` gives `restart`, `stop` and `start`. A script
whose name is one of the words is reached; so is every script a reached script's body names, in any
`package.json` of the repo, before or after the change (`checkReach`). `*` in a word is a wildcard
(`run-s lint:*`). A command that runs `turbo` also reaches each named task's `dependsOn`/`with` closure
from every `turbo.json` (`typecheck` → `^build` → every package's `build`); a `turbo.json` that is not
plain JSON makes every quoted string count. Over-matching is deliberate.

The reach is **unknown** (every changed script counts, as before the amendment) when there is no
accepted list (untrusted project, not accepted, unreadable `checks.json`), when a reached line builds
names at run time (`$`, a backtick, `%VAR%`, a `/regex/` pattern) or runs `nx`, `moon`, `rush`, `lage`,
`ultra` or `wireit`, or when the repo has more than 2,000 `package.json`/`turbo.json` files or 32 MB of
them, an unchanged `package.json` that is not JSON, or more than 20,000 scripts or words to follow (a limit
never cuts the reach short). An accepted list with no checks reaches nothing (only lifecycle and dependency changes count;
such work is never Verified anyway).

## When it runs

`HumanPathsService` (`apps/desktop/src/main/services/human-paths.ts`) watches the supervisor's
summaries. At each new `review.submittedAt` of an agent in its own worktree it reads the changes with
`humanPathChanges(worktree, baseRef)` (`@oide/git`: `git diff --name-status -z -M <merge-base>` plus
every untracked file; for each changed `package.json` its text at the merge-base and in the worktree,
and the repo's other `package.json` and `turbo.json` files, read from the worktree since the diff proves
them unchanged), asks `checkCommands(projectId)` (core: `ChecksService.forProject`, undefined unless
trusted, accepted and readable) and sets `AgentSummary.needsPerson` through
`supervisor.setNeedsPerson`:

```ts
needsPerson: { count, sample: Array<{ path, pattern, source: 'built-in'|'global'|'project'|'package-json'|'scripts'|'unreadable', why?: { kind, name?, check? } }> /* ≤5 */, submittedAt }
```

`source: 'scripts'` is the rule before 2026-12-02 (any `scripts` change); it is no longer produced
but older summaries still read and show it. Nothing matched → the field is cleared. The diff or the project config cannot be read → it is set with
one `unreadable` entry (fails towards a person). A newer submission's check wins over an older one.

## Effect

`needsPerson(summary)` is the one helper other features call. True means: never shown as Verified,
never opened or merged on its own (landing cards, auto-merge). When the verification gate lands, a
run whose checks and review pass ends `needs-person` instead of `verified`.

UI: the Wall tile shows an amber **Needs a person** badge, its tip naming the paths ("Paths:
.oide/checks.json and 1 more."), and the agent counts under Needs you (once the verification gate stops
checking or reviewing it; until then it is Verifying, not waiting on anyone) ([screen-wall](screen-wall.md));
Review lists the matched files and why ([screen-review](screen-review.md)); Settings › Permissions edits the
lists ([screen-settings](screen-settings.md)).

**With every gate end, not only a pass.** A failed gate (Gate failed, also after a fix turn that ended
without a submit) and declared checks that did not run never hide the flag: the Wall shows the "Gate
failed" and "Needs a person" badges together (`needsAPerson` in `stores/agents.ts` also holds for
`isGateFailed`), Review's Verification block reads "Gate failed · needs a person" above the list of
paths, the card comment reads "Gate failed · needs a person: .oide/checks.json. <reason>"
([verification](verification.md#board-cards)), and Review's merge confirmation ("Merge into main?")
lists the paths whatever the gate said. `needsPersonPathsText` (`@oide/protocol`) is the one phrase all
of them use.

Telemetry: `needs_person_flagged` (count bucket, which kinds matched: `scripts` and `dependencies`
for the package.json rule), never a path, a pattern or a script name
([telemetry](telemetry.md)). Security notes: [security](security.md#paths-that-always-need-a-person).

Tests: `packages/protocol/src/human-paths.test.ts` (globs, case, renames, odd paths, built-ins),
`packages/protocol/src/package-json-rule.test.ts` (what passes, what needs a person, the reach, turbo),
`packages/git/test/human-paths.test.ts` (real repos), `apps/desktop/src/main/services/human-paths.test.ts`,
`test/security/human-paths-builtins.test.ts` (the built-ins hold whatever the repo's config says; a
branch cannot change what the checks run through `package.json`, a lockfile or `.npmrc`).
