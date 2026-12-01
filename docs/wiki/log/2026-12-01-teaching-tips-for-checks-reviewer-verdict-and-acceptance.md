## [2026-12-01] build | Teaching tips for checks, reviewer verdict and acceptance criteria

Four one-time teaching tips (existing `OnceTip`, no new component, store or setting) explain where
Review's evidence comes from and ask for acceptance criteria at the right moment:

- `review.checks` on Review › Checks oIDE ran, once a check oIDE ran has a result: "Checked by oIDE".
- `review.verdict` on the reviewer's Pass / Fail: "A second opinion".
- `review.criteria` on the verdict's acceptance criteria checklist: "From the card".
- `board.add-criteria` on the card panel's existing **Add acceptance criteria** button, for a card in
  the queue column with no criteria while Settings › Agents › Ask an independent reviewer is on:
  "Tell the reviewer what done means". The button already shipped with the acceptance criteria card
  (appends the heading once; saving is a user edit, so a queued card needs a new approval).

No new telemetry event: `tip_closed` covers the new ids through `TIP_IDS`. Pages updated:
[design-system](../pages/design-system.md#current-tips), [screen-review](../pages/screen-review.md),
[kanban-boards](../pages/kanban-boards.md#acceptance-criteria).
