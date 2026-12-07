## [2026-12-07] build | Red CI on main goes through the fixer

There were two "main is red" signals and only one of them was fixed on its own: a declared check failing on main
got Autopilot's fixer card, but red GitHub CI on main (`MainCiWatcher`) still added a "main is failing: <workflow>"
card to Proposed for a person, even with Fix main on its own on.

Now, with the setting on and a board with Autopilot on, the watcher offers a workflow that turns red to
`MainFixService.ciFailing` first: the fixer card "Fix main: CI fails on <sha7>" goes to the top of the queue with the
run, the failing jobs, the merges since green and the first 4 KB of `gh run view --log-failed` (new
`GhCli.runFailedLog`), with the same approval by setting, dispatch and landing exemptions. One fixer for both
signals: a fixer already there for the same commit takes the other signal as a comment, and ends only once neither
is red. Jobs that never ran or were cancelled start no fixer (the PR CI rule). After each look the watcher tells the
fixer what is red (`ciLooked`): CI green again ends it and moves a landed fixer's card to Shipped; red on a commit
with the landed fix (its merge commit or a descendant) fails it, with no second fixer. With the setting off nothing
changes. Telemetry `main_fix` gains `source` (checks, ci, both).

Pages: [autopilot](../pages/autopilot.md) (Fix main on its own › Red CI on main, Main stays green, Telemetry,
Tests), [kanban-boards](../pages/kanban-boards.md) (Main CI cards, Fixer cards),
[telemetry](../pages/telemetry.md) (`main_fix`).
