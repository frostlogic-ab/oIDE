## [2026-12-27] build | The river above the line

The Line has the river above its columns: one body as thick as the work in each step, what is stuck as layers inside
Working, the counts, and status chips that light up their agents. How it works:
[screen-wall › The river](../pages/screen-wall.md#the-river).

- The counts moved from the column headings to the river, as in the design.
- The lit group lives in `wallState.ts` as a mark or a list of ids, so the answer cards can light up rows the same way.
- A layer is its share of the body, so it still fits when more than 36 agents work.
- Chips use the rows' 16px marks (the design draws 14px), and their labels shorten at other widths than in the design: the
  ones where every chip of the step still fits with a two-digit count.
- New telemetry: `wall_line_chip_pinned`. New colour tokens: `river-*`.
