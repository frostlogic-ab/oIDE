## [2026-12-08] build | Artifacts: History in the open view, Compare swap/step/restore, Opacity and Difference, navigable code diff

Design usability review card "Compare and History". Past versions and Restore lived only in the grid's
detail pane (a 190 px frame); Compare had two selects, Side by side and a wipe Overlay, and a fixed
side-by-side diff that said nothing when there was nothing to show.

- The open view's View switch gains **History** (`HistoryView.tsx`): a version rail and the selected
  version full size (a design's snapshot at the Preview's Size, so React past versions render there
  too), with Compare with current and Restore vN (`artifacts.restore` through the Viewer, loaded as
  our own save).
- Compare: ⇄ Swap (X), ‹ › moving both sides a version (, / .), Restore for the past side, and notes
  for the same version on both sides and for identical text.
- Compare › Visual: **Opacity** (onion skin slider) and **Difference** (`mix-blend-mode: difference`)
  layouts, and hold-to-flip (H or the button) in the stacked layouts.
- The code diff: Side by side / Inline (inline beside the Agent panel), Previous / Next change on the
  Review keys `[` / `]`, "Change 2 of 5".
- New key bindings `artifacts.olderVersion`, `artifacts.newerVersion`, `artifacts.compareSwap`,
  `artifacts.compareFlip`; new telemetry `artifact_compare_layout` and `artifact_version_restored`.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [telemetry](../pages/telemetry.md).
