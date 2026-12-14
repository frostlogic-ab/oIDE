## [2026-12-14] build | Pre-warming prepares worktrees for the next cards while every slot is busy

Pre-warming asked for no more ready worktrees than free Max running slots. While Autopilot works through a queue every
slot is taken, so nothing was prepared. Autopilot starts the next card 250 ms after a builder ends its turn, so every
card after the first began in a cold worktree. `WorktreePrewarmer` now counts every eligible card of a board that
holds on nothing or only on `no_slot` (`wanted`), up to Keep up to N, whether or not a slot is free. Boards held by
anything else still count only up to the free slots. A paused Autopilot, or a board held by `paused`, gets none. The
CPU gate, one preparation at a time and the pool's limit are unchanged.

`WorktreePool.take` now says whether a worktree was prepared ahead. The agent's setup is then noted as `prewarmed`
(setup times, Usage › Flow, `agent_setup { how }`); it was noted as `reused` before, so `prewarmed` was never sent. No
new event. Updated [git-worktrees](../pages/git-worktrees.md) › Pre-warming.
