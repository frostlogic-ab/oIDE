## [2026-12-27] build | Merge ready branches from the line

Finished work has two cards in the Line's answer strip: "3 branches are ready" per project, which merges them one after another
after a confirm, and "2 are ready for review" for the rest. How it works:
[screen-wall › Merging from the line](../pages/screen-wall.md#merging-from-the-line).

- The merge call, its toast and the Push offer moved from Review's summary panel to `lib/mergeAgent.ts`; Review behaves as before
  ([screen-review](../pages/screen-review.md)).
- Everything that lets work merge unread is asked again right before each merge, not only the prediction: the confirm can stay open
  while an agent goes back to work or the main checkout changes branch.
- The card says "Lands 3 in main.", not the design's "The rest pick up the new main.": that is only so with Keep branches current on.
- `wall_line_answered` has the cards `merge` and `review` ([telemetry](../pages/telemetry.md)).
