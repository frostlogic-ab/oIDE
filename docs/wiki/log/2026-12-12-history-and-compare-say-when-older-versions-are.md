## [2026-12-12] build | History and compare say when older versions are no longer kept

Artifacts keep only their newest N versions (ADR 0051), so the screens that reach back now say so
instead of erroring ([screen-artifacts](../pages/screen-artifacts.md)). History's rail ends with
"Older versions are not kept (Settings › Artifacts keeps the newest N)" once the oldest kept version is
past v1, linking to Settings › Artifacts & claude.ai. Compare (Visual and Code) offers only kept versions; a
side pruned while open stays in its select disabled and the pane explains, and the store's "no longer
kept" refusal shows as a note, not an error. `artifacts.designChanges` asked for changes since a pruned
version lists them from the oldest kept one after it (`notKept`, "v3 is no longer kept; showing changes
from v5."), so Plan the build's Changes since and the planner's change list no longer fail
([kanban-boards](../pages/kanban-boards.md)). Comment pins were checked: they never read a past snapshot.
