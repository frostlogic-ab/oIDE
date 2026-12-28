## [2026-12-28] build | Agents write Conventional Commits where the project uses them

Most work on `main` had no changelog line: 1.15.0 merged 113 branches, and 15 of them got one. Two changes together did
it. Since 2026-12-06 nearly all work lands as a merge and not as a squashed pull request, so release-please reads the
agents' own commits and not a checked title. And since 2026-12-14 builders in a Merge-into-main project get no
`prContract`, which held the only mention of Conventional Commits. Of the branches merged from 2026-11-26 to
2026-12-05, 41 of 44 had a conventional commit; from 2026-12-22 to 2026-12-28, 77 of 259.

- `CONVENTIONAL_COMMITS_CONTRACT` follows the commit line for Claude Code, Antigravity and Codex builders, in every
  landing mode, when `LaunchContext.conventionalCommits` is true. Main answers the new `SettingsProvider` port with
  `readPrConventions`, the detection pull request titles already use. Other projects' prompts are unchanged.
- `CLAUDE.md` says the rule for this repository, so agents of an oIDE without this change follow it too.
- oIDE's `Merge <branch> (<title>)` commits stay as they are: release-please skips them, and a conventional subject there
  would list a change twice.
- `test/integration/commit-convention.test.ts` reads the prompt of a builder in a Merge-into-main project with and
  without release-please. No new telemetry: nothing a person does or sees in oIDE changed.

Not changed: the lines missing from 1.15.0 and before.

Pages: [release-pipeline](../pages/release-pipeline.md), [agent-supervisor](../pages/agent-supervisor.md),
[verification](../pages/verification.md).
