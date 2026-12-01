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
  and shows the built-ins read-only.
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
