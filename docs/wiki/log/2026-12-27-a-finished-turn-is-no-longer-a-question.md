## [2026-12-27] build | A finished turn is no longer a question on the Line

A `turn-ended` agent had the amber question mark on the Line and a "1 has a question" card, though it asked nothing
([ADR 0064](../../adr/0064-a-turn-that-asked-nothing-ends-as-turn.md)) and its tile is neutral.

- Its own mark, `ended`: a light grey dot, chip "turn ended", text "Turn ended" as on the tile
  ([the line](../pages/screen-wall.md#the-line)). No answer card, and in none of the river's stuck or waiting layers.
- In Working it comes after what waits or fails and before what runs. Focus's agent list has the same order.
- A turn that Auto mode stopped keeps the question mark, its text and its card: it does wait for the person.
- The river can now have seven chips, so its labels give way at larger widths while the new one is there. Measured in Chrome
  with two-digit counts, windows from 2560 to 420px.
- Telemetry: `ended` is a new value of `wall_line_chip_pinned`.
