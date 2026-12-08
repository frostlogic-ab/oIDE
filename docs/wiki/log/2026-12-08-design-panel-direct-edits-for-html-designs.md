## [2026-12-08] build | Design panel direct edits for HTML designs

The Design panel's fields now edit an HTML design directly
([screen-artifacts.md › Direct edits](../pages/screen-artifacts.md#direct-edits-design-panel)): text in
place (double-click), type, colour, fill, stroke, radius per corner, size (Fixed / Hug / Fill), margin
and padding, auto layout for flex containers, shadow and opacity. A change shows in the preview at once
(`oide-apply-style`), is kept as a pending edit with Undo / Redo, makes the view dirty like Code, and
Save / Ctrl+S writes it through the new `artifacts.applyDesignEdits`
([artifacts.md › Direct edits](../pages/artifacts.md#direct-edits)), which locates each element with the
source map and writes one version "Edited in the Design panel: N changes". Elements the map cannot
write become a request: Ask the agent. ADR 0046 gained an amendment (the first writer). New telemetry
event `design_edit` ([telemetry.md](../pages/telemetry.md)).
