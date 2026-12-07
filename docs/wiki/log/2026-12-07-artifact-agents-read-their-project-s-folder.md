## [2026-12-07] build | Artifact agents read their project's folder

An artifact agent (board, doc, design, whiteboard) was told only its artifact id and an empty scratch
folder, so "check the codebase and create cards" sent it hunting for the repository. Now the supervisor
passes the project's folder and name to every Claude Code artifact agent's launch, as it already did
for a board's planning agent. `artifactContract` and `boardArtifactContract` name them, read-only
(Read, Grep, Glob, read-only git), and keep the rule that the agent changes only its artifact. The
CLI gets path rules on the folder, in `--settings` (`projectReadOnlyRules`): `Read(//…/**)` allowed
(reads, Grep and Glob without a prompt) and the edit tools denied. Not `--add-dir`: the agent keeps
Bash, and in a working directory acceptEdits would accept rm, mv or sed there without a prompt (found
in review). Without a project folder, or for a path a rule cannot name
exactly, nothing changes. Pages: [artifacts.md](../pages/artifacts.md),
[kanban-boards.md](../pages/kanban-boards.md).
