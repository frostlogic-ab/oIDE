## [2026-12-08] build | Design panel edits: never lost, listed, Undo discard, request shown before it goes

From the design usability review. The Styles tab's variable edits now live in `draftStore.ts`
(`designVars`) like the direct edits, so turning Select off, selecting an element, switching to Code or
closing the view no longer drops them: they stay live in the frame, count as unsaved (close dialog,
Keep as draft, the grid's Unsaved badge, Code read-only) and have a footer strip in the Design panel
whatever is selected; the header's Save writes them after the direct edits. The pending bar names both
kinds ("3 to save · 2 for the agent") and lists the changes by element (click selects, × takes one
back). Discard has Undo discard. Edits Save cannot write stay as requests for the agent with why.
The read-only Code notice has Save, Discard and Show in Design panel. Ask the agent shows the editable
request first, then Send or Add to Feedback, for the Design panel and the Styles tab alike.
`design_edit` gained the outcomes queued, restored, reverted and refused.

Pages: [screen-artifacts](../pages/screen-artifacts.md#direct-edits-design-panel),
[telemetry](../pages/telemetry.md).
