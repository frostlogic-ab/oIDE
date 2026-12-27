## [2026-12-27] build | An open artifact and its agent on a phone

Card c_5d7e7f73fv. On a phone the Agent panel and the artifact shared 390px, so neither could be used.
[An open artifact on a phone](../pages/screen-artifacts.md#an-open-artifact-on-a-phone) describes the layout.

- The artifact or its agent, one at a time, with a switch that marks an agent that waits. What was typed in either stays.
- Save and "…" in the header; Files and Outline are sheets; History has a Version select; comparisons start Inline or on Overlay.
- `setPanelOpen` takes the artifact, and on a phone it leaves the choice for wide windows alone.
- New for other screens: `components/Sheet.tsx`, a sheet for what is no panel elsewhere ([phone](../pages/phone.md#side-panels-are-sheets)).
- No telemetry event: a phone reaches oIDE in web mode only, which sends none ([telemetry](../pages/telemetry.md)).
- At 1280px, 18 pictures of docs, designs, whiteboards, a board and the agent are pixel for pixel what they were.
- Not checked on a real iPhone or Android phone, nor Monaco with a real on-screen keyboard.
- Tests: `e2e/phone-artifact-viewer.spec.ts` and new cases in `AgentPanel.test.tsx`, `Editors.test.tsx`, `VersionDiff.test.ts`.
