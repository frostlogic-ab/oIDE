## [2026-12-01] build | One-time teaching tips (spawn dock tab, Settings)

Added reusable one-time teaching tips. `@oide/ui` gains `TeachingTip` (a dark card with an accent
border and an arrow pointing at an anchor, placement top/bottom/left/right, kept inside the window,
×, Got it, Esc). The desktop renderer's `OnceTip` shows each tip once, ever: the id is saved in the
new setting `ui.tipsSeen` the moment it appears, only one tip shows at a time (`stores/tips.ts`), and
it waits for settings and for any modal dialog. Ids live in `TIP_IDS` (protocol). First tips:
`spawn.minimized` on the status bar dock tab ("Your draft is parked here": click restores, × discards)
and `settings.intro` on the rail's Settings button on first launch. Telemetry: `tip_closed` (`tip`,
`how`: dismissed / acted / gone). Pages: [design-system](../pages/design-system.md#teaching-tips),
[screen-spawn](../pages/screen-spawn.md), [desktop-shell](../pages/desktop-shell.md),
[telemetry](../pages/telemetry.md).

CI follow-up: on a fresh e2e profile the Settings tip (a non-modal `role="dialog"`) also matched a
bare `getByRole('dialog')` in `merge-conflicts.spec.ts`. E2E launches now set `OIDE_E2E_TIPS=off`
(unpackaged builds only; main marks every tip seen before the window opens), and the new
`e2e/tips.spec.ts` opts back in to cover both tips end to end. See [testing](../pages/testing.md).
