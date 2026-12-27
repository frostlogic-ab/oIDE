## [2026-12-27] build | The Line's legend explains the marks on screen

The Line has nineteen marks and the sidebar's legend named three colours, so people hovered over rows to learn them.

- On the Line the legend lists the marks its rows have now, landed ones too, drawn with `StatusMark` itself. It follows scope,
  search and status ([the Line view](../pages/screen-wall.md#the-line-view)). Tiles and Archived keep the legend they had.
- `MARK_PHRASE` in `lib/line.ts` has one phrase per mark. The rows' status text uses it where nothing more exact is known;
  a mark without a phrase does not compile and fails `lib/line.test.ts`.
- Work in review is now a half-filled green ring; work in checks stays an empty one. They looked the same.
- No telemetry: the legend has nothing to click.
