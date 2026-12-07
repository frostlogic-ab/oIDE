## [2026-12-07] build | Center Dialog scrolls its body on a short window

The `center` variant of `Dialog` (packages/ui) capped its height at the window but never let its children
shrink or scroll, so on a short window (a 13" laptop, the macOS CI runner at ~1100x668) a tall dialog pushed
its footer actions out of the viewport: the telemetry first-run question's "No thanks" could not be clicked.
Now the center body is a `flex-col gap-3.5 min-h-0 overflow-y-auto` wrapper, like the `top` variant's; the
header and footer do not shrink. The body bleeds into the dialog padding (`-mx-5 px-5 -my-2 py-2`) so focus
rings and the 8px drop overlay of the new-artifact dialog are not clipped. No body is rendered when a dialog
has no children (title and footer confirms look as before).

All 41 center dialogs were checked for popovers a scroll container would clip: every `Menu` inside one is
`portal`, `Tooltip` / `TeachingTip` portal, and `Select` is a native `<select>`. The rule is now on
[design-system](../pages/design-system.md): a popover inside a `Dialog` portals out. The dev:web mock opens the
telemetry question with `?telemetry=prompt` for screenshots.
