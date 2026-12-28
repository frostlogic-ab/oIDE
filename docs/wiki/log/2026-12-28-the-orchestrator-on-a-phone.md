## [2026-12-28] build | The orchestrator on a phone

Card c_nhvm7xhgxd. The panel was wider than a phone, opening it brought up the keyboard, and with it open the countdown's Cancel
lay outside the screen. [On a phone](../pages/orchestrator.md#on-a-phone) describes what it is now.

- The panel is a sheet without a pin; touch does not focus its text box, and Enter adds a line.
- The countdown and the driving banner joined the voice lines in the column of `BottomLines.tsx` ([phone](../pages/phone.md#the-frame)).
  Its distance from the edge (`--toast-lift`, or `--panel-lift` over the panel) now shrinks in a low window, so no line leaves it.
- Decided here: a drive that starts closes the panel on a phone, unless a next message is half written. "Show me" would show nothing otherwise.
- No telemetry event: a phone reaches oIDE in web mode only, which sends none ([telemetry](../pages/telemetry.md)).
- Not checked on a real iPhone or Android phone.
- Tests: `e2e/phone-orchestrator.spec.ts` and new cases beside the components.
