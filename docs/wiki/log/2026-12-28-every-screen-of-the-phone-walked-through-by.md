## [2026-12-28] review | Every screen of the phone walked through by touch

Card c_z8am1pc2hp. A new spec, `e2e/phone-walkthrough.spec.ts`, opens every screen, and every sheet, dialog, menu and overlay but six, by touch with a full
profile, takes a picture of each and checks reach, field size and target size. The six are the drop overlay, `ErrorBoundary`, `UpdateButton`, the status bar's popovers,
Export video, and a video take that plays; the tables say why. Some states the page is only told of (a conflict, evidence, a video session); the tables name them. [phone](../pages/phone.md#what-is-still-wrong) has the table with
what is still wrong, what an emulated phone cannot show, and a list to try on a real iPhone and Android phone. All eight tasks work from start
to end. One point is high: a turned phone gets the desktop layout (c_acw1symb06). Twelve cards were added for what was not fixed.
Fixed on the way: Focus showed the first message of the agent before (`useHeldHistory`, [screen-focus](../pages/screen-focus.md)); the
New folder button in Move to folder was cut off; about twenty-five small targets got 44px; no keys are shown by touch.
