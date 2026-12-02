# Paths that always need a person

Some changes never land without a person reading them, whatever the measured checks and a reviewer
agent say ([ADR 0035](../../adr/0035-paths-that-always-need-a-person.md)). Part of the Autopilot gate.

## The lists (add-only)

| List | Where | Who edits it |
| --- | --- | --- |
| Built in | `BUILTIN_HUMAN_PATHS` in `@oide/protocol`: `.oide/**`, `.claude/**`, `.mcp.json`, `.agents/**`, `.github/workflows/**` | nobody (never stored) |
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

**Scripts trigger.** `scriptsChanged(base, head)` compares the `scripts` object of a `package.json` at
the merge-base and in the worktree (key order ignored). New with scripts, deleted, not JSON, a link or
over 1 MB: changed. A change to `dependencies` only is not.

## When it runs

`HumanPathsService` (`apps/desktop/src/main/services/human-paths.ts`) watches the supervisor's
summaries. At each new `review.submittedAt` of an agent in its own worktree it reads the changes with
`humanPathChanges(worktree, baseRef)` (`@oide/git`: `git diff --name-status -z -M <merge-base>` plus
every untracked file, and the scripts check) and sets `AgentSummary.needsPerson` through
`supervisor.setNeedsPerson`:

```ts
needsPerson: { count, sample: Array<{ path, pattern, source: 'built-in'|'global'|'project'|'scripts'|'unreadable' }> /* ≤5 */, submittedAt }
```

Nothing matched → the field is cleared. The diff or the project config cannot be read → it is set with
one `unreadable` entry (fails towards a person). A newer submission's check wins over an older one.

## Effect

`needsPerson(summary)` is the one helper other features call. True means: never shown as Verified,
never opened or merged on its own (landing cards, auto-merge). When the verification gate lands, a
run whose checks and review pass ends `needs-person` instead of `verified`.

UI: the Wall tile shows an amber **Needs a person** badge and the agent counts under Needs you (once the
verification gate stops checking or reviewing it; until then it is Verifying, not waiting on anyone)
([screen-wall](screen-wall.md)); Review lists the matched files and why ([screen-review](screen-review.md));
Settings › Permissions edits the lists ([screen-settings](screen-settings.md)).

Telemetry: `needs_person_flagged` (count bucket, which kinds matched), never a path or a pattern
([telemetry](telemetry.md)). Security notes: [security](security.md#paths-that-always-need-a-person).

Tests: `packages/protocol/src/human-paths.test.ts` (globs, case, renames, odd paths, scripts),
`packages/git/test/human-paths.test.ts` (real repos), `apps/desktop/src/main/services/human-paths.test.ts`,
`test/security/human-paths-builtins.test.ts` (the built-ins hold whatever the repo's config says).
