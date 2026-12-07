## [2026-12-07] build | Language server install prompt: Dismiss is not Don't ask again

The Files toast that offers to install a missing language server had Install and No, and no close
button (Toasts hid Dismiss whenever a toast had a second answer), so the only way to clear it was No,
which suppresses the offer for that language for good. Now sticky toasts keep Dismiss (×) after
their buttons even with a second answer (timed toasts with one look as before); the prompt's No is
renamed Don't ask again (same behaviour), Dismiss stores and counts nothing (the next run asks
again), and the toast says where to install later: the tab bar's "<server> not installed" menu.
Pages: [screen-files](../pages/screen-files.md), [telemetry](../pages/telemetry.md) (`declined`
now means Don't ask again; no new outcome).
