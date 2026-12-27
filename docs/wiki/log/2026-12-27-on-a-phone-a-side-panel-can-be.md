## [2026-12-27] build | On a phone a side panel can be a full-width sheet

Panels keep 180 to 320px and main 360px, so on a phone whole panels were cut off. [phone](../pages/phone.md#side-panels-are-sheets)
has the rules and an example.

- `ResizableAside` takes an optional `sheet` (`open`, `onClose`, `title`): on a phone a sheet over the screen area, or hidden. The
  content stays the same mounted elements, so a draft survives turning the phone. Without the prop nothing changes.
- `lib/backStep.ts`: the browser's Back closes what is open before it leaves oIDE. An open sheet has its own history entry, taken
  away when it is closed another way, after a reload too. Settings and boards can use `useBackStep`.
- `lib/useSheet.ts`: focus in, kept and returned (also on an iPhone, where a tapped button gets no focus); Esc.
- `MAIN_MIN_CLASS` lifts main's 360px on a phone, once all panels of a screen are sheets.
- First use: [Source control](../pages/screen-source-control.md)'s right column, opened by **Needs you**. It was picked over the
  Marketplace because it is the screen's only panel. The other screens have their own cards.
- `phone-sheets.spec.ts` ([testing](../pages/testing.md)). Not checked on a real iPhone or Android phone. No telemetry event: a sheet
  is the only way to a panel there, so counting it answers nothing.
