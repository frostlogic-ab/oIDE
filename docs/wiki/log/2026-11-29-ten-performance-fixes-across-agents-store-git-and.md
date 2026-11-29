## [2026-11-29] build | Ten performance fixes across agents, store, git and the renderer

A performance pass over the hot paths that run per agent event, per git refresh and per render. No
behaviour change intended; each fix has tests.

1. `AgentReducer.apply` stringified the whole summary twice per event (token deltas included). It
   now compares the shallow copy key by key.
2. The driver's stdout/stderr splitter searched the whole buffer on every chunk, quadratic for a
   large line (a big tool result). `LineSplitter` searches only the new chunk.
3. Store: hot statements are prepared once (`cachedStatement`); the live summary save no longer
   reads and re-validates the row back (`writeSummary`); per-account totals read each agent's spec
   once instead of once per usage sample.
4. Store: the raw CLI line is stored as the JSON text it is (`appendJson`) instead of parse +
   stringify; event pages no longer read the `raw` column.
5. Renderer agents store: a batch of only streaming deltas no longer sets state (every subscriber ran
   up to 60 times a second); the terminals subscriber ignores changes that are not agents.
6. Focus: `toolDiff` (an LCS diff) is cached per input object, and transcript rows no longer
   re-render on every batch (`subEvents` / `now` moved to a context only subagent cards read).
7. Git: `numstat` counts untracked lines from bytes instead of building a patch per file, 8 files at
   a time; `WorktreeManager.info` gets the stat and changed files from one pass (`diffSummary`).
8. Git service: a diff refresh of a watched worktree that moved nothing (a Read or Grep) no longer
   sends `git.changed`, which made the renderer reload all of Source control; `prAvailable` uses
   the cached remote check (a cached "no remote" is checked again). Today this mostly helps agents
   working in the project folder: agent worktrees are registered as roots before their first summary,
   so `onSummary` never starts a watcher for them (existing behaviour, left for a follow-up), and an
   unwatched checkout still notifies on every refresh.
9. Path guard: `assertInsideAny` resolves the candidate once and each root once (it ran several
   `realpathSync` per root on keystroke-rate LSP calls).
10. Main: `ExtensionRegistry.enabledFor` reads `.oide/extensions.json` once per call, not once per
    extension; internal agent lookups (git watcher, LSP checkout, trust resolver, accounts) use the
    supervisor's list instead of re-validating every summary.

No telemetry change: these are internal costs with no product question attached.

Pages: [agent-supervisor](../pages/agent-supervisor.md), [storage](../pages/storage.md),
[git-worktrees](../pages/git-worktrees.md), [screen-focus](../pages/screen-focus.md).
