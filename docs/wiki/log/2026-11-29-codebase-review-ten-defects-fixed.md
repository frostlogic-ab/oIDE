## [2026-11-29] review | Codebase review: ten defects fixed

A read-through of agent-core, mcp-server, store, git, protocol, main, the renderer and the extension
host turned up these defects. Each one is fixed and has a regression test.

1. **Supervisor**: Stop, Archive, Remove or Quit during a launch (for example while `.oide/setup` ran)
   still spawned the CLI and sent the goal, and left orphan processes outside Max running. The launch
   is now abandoned: a launch token that Stop bumps, one launch per agent at a time, and no status
   from a cancelled launch. Setup runs again on the next launch until it has succeeded, so Resume
   after a failed or cancelled setup no longer skips it (in memory only, not across restarts).
   `pump()` also logs its failures instead of raising unhandled rejections.
   See [agent-supervisor](../pages/agent-supervisor.md).
2. **Keymap**: single keys typed inside a modal dialog reached the screen behind it, so Y in an image
   preview approved a hidden permission. See [desktop-shell](../pages/desktop-shell.md).
3. **IME**: Enter that committed an input-method candidate sent the message (Composer, artifact
   agent panel), ran the command-bar row, or saved board titles.
4. **Store**: `ended_at` moved forward on every later save of an ended agent, so Usage reported runs
   lasting days. It is now stamped once per end.
5. **Git diff**: untracked symlinks were read through to their targets, which can sit outside the
   worktree. They now show their target path. See [git-worktrees](../pages/git-worktrees.md).
6. **`.oide` files**: reads had no size limit and accepted FIFOs. Writes went through a `.oide`
   symlink. See [security](../pages/security.md).
7. **Path guard**: a dangling symlink passed `assertInside`, so `files.write` could create its target
   outside the checkout.
8. **`.git` guard**: the check was case-sensitive, so `.GIT` could be deleted on Windows and macOS.
   It now also catches `.git.`, NTFS stream specs and 8.3 short names.
9. **Roots**: restore and unarchive registered an artifact agent's app-data folder as a worktree
   root.
10. **Extension host**: a command waiting on a crash restart hung forever if the extension was
    disabled during the backoff. See [extensions](../pages/extensions.md).

The audit also found these, which were left for later:
- Restore treats every agent as started, because `sessionId` is always set. A never-started agent
  then resumes a session that does not exist.
- Permission prompts abandoned by the CLI stay pending.
- `projects.trust` has no native confirmation.
- CLI detection can race.
- A ref allow-list rejects `#` in branch names.
- Archived-event compaction is not idempotent.
