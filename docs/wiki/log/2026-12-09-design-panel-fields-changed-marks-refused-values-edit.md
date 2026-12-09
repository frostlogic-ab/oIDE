## [2026-12-09] build | Design panel fields: changed marks, refused values, Edit text, Show in Code, colour variables

Design usability review, the Design panel's fields (`DesignEditor.tsx`, `DesignEditFields.tsx`,
`useDesignEditing.ts`, `designEdits.ts`):

- A field with a pending edit is marked with an accent dot; the dot resets that field alone to the
  page's value (a `reset` edit: `effectiveEdits` drops every edit of the property, Undo brings it back).
- A refused value (main's rules, or `CSS.supports` for the property) no longer only toasts: the field
  shows its last good value and says why under it ("Use a length like 24px, 1.5rem or 50%.").
- With several elements selected, field edits apply to all of them and the panel says "Fields edit all N".
- The header shows where the element is written (`App.jsx:12:5`, `index.html:14`) and Show in Code
  opens Code there (`SourceEditor` `reveal`).
- Edit text and F2 start in-place text editing (`oide-edit-text` in the picker, F2 inside the frame too).
- Text, Fill and Stroke offer the design's colour variables as swatches that write `var(--name)`.

New telemetry event `design_field_action`. Updated [screen-artifacts](../pages/screen-artifacts.md#direct-edits-design-panel)
and [telemetry](../pages/telemetry.md).
