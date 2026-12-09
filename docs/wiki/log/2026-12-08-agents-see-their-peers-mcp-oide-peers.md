## [2026-12-08] build | Agents see their peers (mcp__oide__peers)

Several agents of one project changed the same files without knowing it; the person found out only at
merge time. Agents now read what their siblings change ([ADR 0049](../../adr/0049-agents-see-their-peers.md)):

- New MCP tool `peers {note?}` with a `PeersBackend` ([mcp-server](../pages/mcp-server.md)): the note (one
  line, cut to 200 characters) is kept in memory per agent and shown to its peers; the answer is plain text
  under 3 KB, peers and files that overlap with the caller's own changes first.
- Main's `PeersService` (`services/peers.ts`, [git-worktrees](../pages/git-worktrees.md)): the other live
  branch agents of the same project with their changed files against their base, uncommitted included,
  40 per peer; never reviewers, planners, artifact agents, archived agents or other projects. No merge-tree.
- The worktree contract (Claude Code, Codex, Antigravity) gets two short lines; the tool is pre-allowed
  ([agent-supervisor](../pages/agent-supervisor.md)).
- Telemetry `peers_read` with bucketed `peers` and `overlapping` counts and a `note` boolean
  ([telemetry](../pages/telemetry.md)).
