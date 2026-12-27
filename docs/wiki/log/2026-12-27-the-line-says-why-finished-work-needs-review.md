## [2026-12-27] build | The Line says why finished work needs Review

Some finished work got a Merge button on the Line and other work only "ready for review", without a reason, so a person had to open each
one to learn it. See [screen-wall › Merging from the line](../pages/screen-wall.md#merging-from-the-line).

- The review card has a line per reason ("Fix login: changes in files that always need a person."); work with the same reason shares one, with a count.
- The row's tooltip says the same on the Line ("Cannot merge from the Line: …"), not in Focus's list.
- One map of texts (`BLOCKED` in `lib/mergeAgent.ts`) for the card, the tooltip and the toast after a merge, reworded to read the same after one
  title or several. A test fails when a reason in `LINE_MERGE_BLOCKS` has no text.
- Two reasons are new, split off from others: files that always need a person (was "needs a person"), and changed files that could not be read (was
  "changes files that configure agents").
- No new telemetry: `wall_line_answered` already counts the review card.
