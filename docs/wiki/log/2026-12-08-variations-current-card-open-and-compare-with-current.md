## [2026-12-08] build | Variations: Current card, Open and Compare with current; confirm and Undo for Discard

Design usability review card. The Variations view had no baseline and its thumbnails are cut and do not scroll;
the only way to see a variant full size was Comment, which also turned the Comment tool on. Discard removed the
comments pinned on a variant's page with no question, and pins live outside versions, so History could bring the
files back but not the comments.

- A **Current** card (the entry page, scaled) sits beside the grid, with **Open**. Each variant gets **Open**
  (Preview on its page, no tool on; the toolbar chip gains **Back to variations**) and **Compare with current**
  (the entry and the variant in Visual compare inside the view; `VisualSide.current` lets `VisualCompare` show
  two pages of the current version).
- Discard and Discard the others ask first when comments would go. The toasts of Use this one and Discard carry
  **Undo**: `artifacts.restore` of the version before (on top of the version it made) and the pins put back
  (`feedbackStore` `putBack`).
- `artifact_variants` gains `opened`, `compared` and `undone`.

Pages: [screen-artifacts](../pages/screen-artifacts.md#variations), [artifacts](../pages/artifacts.md#variations),
[telemetry](../pages/telemetry.md).
