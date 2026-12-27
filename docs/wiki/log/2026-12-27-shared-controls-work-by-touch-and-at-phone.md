## [2026-12-27] build | Shared controls work by touch and at phone size

oIDE had no phone styles. The shared parts now have them, with the rules for every other phone card in the new page
[phone](../pages/phone.md).

- `phone:` (window under 700px) and `touch:` (a finger) class variants, `usePhone()`.
- By touch: 44px controls in the kit, 16px text in every field (also the ones outside the kit), tooltips that a tap does not leave open.
- `Dialog` fits the visible window and takes the full width on a phone; a `top` dialog no longer runs 32px past the window.
- `lib/viewport.ts` follows the visible part of the window, so Safari's keyboard does not cover the focused field.
- A long press opens every right-click menu; `context_menu_opened` takes `via: touch` ([telemetry](../pages/telemetry.md)).
- `launchWebApp(env, { phone: true })`, `e2e/phone.ts` and `phone-controls.spec.ts` ([testing](../pages/testing.md)).
- Not checked on a real iPhone: the Safari part is covered by unit tests only.
- After review: the 16px rule is `!important` in the base layer, so it also beats a caller's `text-[13px]!` (the Commit message had
  one), and `Dialog` drops a caller's minimum size on a phone (Sketch).
