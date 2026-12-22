## [2026-12-22] build | spannercg: agents in worktrees use their project's index

An extension's MCP server can now name the project it serves: `${project.path}` as a whole argument or env value becomes
the main checkout of the agent's project, from oIDE's own project list. Unknown `${project.…}` names are refused.
spannercg starts as `serve --mcp --path ${project.path}`, the one way ADR 0065 found to work (upstream has no environment
variable for it), so all agents of a project share its one index and nothing is written into a worktree.

An MCP server can also carry `instructions`, added to the system prompt on Claude Code, Antigravity and Codex; built-in
extensions only. spannercg uses them to say that the index shows the main checkout and not the agent's edits. Its paths are
relative to the project, so they need no translation; that its answers claim to replace a Read is recorded as a gap.

Checked by hand on Windows with Claude Code and spannercg 0.1.19 (`apps/desktop/e2e/spannercg-worktree-real.spec.ts`, opt-in):
one project with a git remote and one without, in a folder with a space, `&` and `%`. In both, the agent found the function
with `spannercg_explore`, edited its own copy, the main checkout stayed unchanged, and `git status` in the worktree showed
only that edit. Not tried by hand: Antigravity and Codex agents. No telemetry event: `builtin_extension_toggled` already
says who turns spannercg on, and the path is never sent.

Pages: [extensions](../pages/extensions.md), [security](../pages/security.md), [agent-supervisor](../pages/agent-supervisor.md).
