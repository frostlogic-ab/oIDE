## [2026-12-28] build | A turned phone gets the phone layout

Card c_acw1symb06. A phone on its side (844 × 390) got the desktop layout, with the text field and Send of an open artifact and of the
orchestrator below the window. Written down in [phone](../pages/phone.md#a-turned-phone).

- **It gets the phone layout**: `phone:` is also true for a finger in a window under 500px high, on a screen with a side under 500px. The
  screen is asked so that a tablet with its keyboard open keeps its layout. Turning the phone therefore loses no sheet, draft or section.
- **`turned:`** gives the height back: a lower bottom bar, message boxes and headers in one row, a half sheet on the right.
- **`focus-narrow:` and `wall-narrow:`** replace the two container queries of Focus and Agents, so a phone always has their narrow form.
- **Unchanged**: 14 screens measured before and after (place, size, padding and text size of every visible element) at 1280 × 800 and
  760 × 800 with a mouse, at 1024 × 768 with touch, and at 390 × 844. All the same.
- Found on the way and not fixed: the swipe test of `phone-terminal.spec.ts` fails with and without this change (c_jbq4fkhl2p).

No telemetry: how a layout fits is no product question.

After the review, the same day:

- **Files**: the terminal covered a file opened while it was open. Now the one opened, touched or focused last is in front ([screen-files](../pages/screen-files.md#on-a-phone)).
- **`writing-low:`**: with the keyboard open, a dialog's title and footer left no room for its field (Spawn, New artifact, Add custom). The whole dialog scrolls there.
- A board's focus goes to the New card button that shows, and a test finds a phone asked for by its width alone.
