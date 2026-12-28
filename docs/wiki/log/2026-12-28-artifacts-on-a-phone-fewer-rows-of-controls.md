## [2026-12-28] build | Artifacts on a phone: fewer rows of controls

The two faults of the phone walkthrough (card c_2w4hx57q4v). The grid has two rows over it instead of six: search, Filter (project and
order), + New and "…" (New folder, Research…, Select), then the kinds. An open artifact has three rows at most instead of four: the view
switch shares the row of the part switch. The view switch stays a switch rather than a select, so that a view is still one tap away.
A wide window is as it was. `phone-artifacts.spec.ts` measures where the first artifact starts, `phone-artifact-viewer.spec.ts` counts
the rows over a doc. No telemetry: the same commands from other places, which answers no product question.
Pages: [screen-artifacts](../pages/screen-artifacts.md), [phone](../pages/phone.md), [design-system](../pages/design-system.md).
