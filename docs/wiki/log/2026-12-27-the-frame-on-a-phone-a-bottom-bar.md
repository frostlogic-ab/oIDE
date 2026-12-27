## [2026-12-27] build | The frame on a phone: a bottom bar, Status and a top bar that fits

On a phone the rail and the status bar took room no screen had to spare, and what the status bar says was in tooltips a finger
cannot open. [phone](../pages/phone.md#the-frame) describes the frame now; [desktop-shell](../pages/desktop-shell.md) links there.

- A bottom bar with Agents, Artifacts, Source control, Autopilot and More, which lists the other screens, extension screens by name.
  Bar and Spawn chip are gone while the on-screen keyboard is open.
- More › Status has every part of the status bar as text, with Pause and Resume for Autopilot, landing and notifications. The parts
  share their hooks with `StatusBar`. A dot on More when something there needs the person; a pause is their own choice, so no dot.
- Top bar: the command bar is an icon, the project scope a native select. The command bar has the full width and no key hints.
- Toasts, the connection banner and the voice lines stand in one column above the bar (`BottomLines`); each had a place of its own.
- `goToScreen` for the phone specs. It goes by the window's width: going by what showed made a spec hang right after a turn of the phone.
- No telemetry event: a phone reaches oIDE in web mode only, which sends none ([telemetry](../pages/telemetry.md)).
- Not checked on a real iPhone or Android phone. The Agents screen's own project menu is still cut off there; that is its own card.
