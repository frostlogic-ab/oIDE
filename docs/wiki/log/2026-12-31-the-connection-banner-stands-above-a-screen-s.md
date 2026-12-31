## [2026-12-31] build | The connection banner stands above a screen's lower bar

In web mode "Reconnected" and the lines about a lost connection lay over the bar with Back and Continue in
[setup](../pages/setup.md#the-screen). `WebConnectionBanner.tsx` now adds `--toast-lift` to its distance from the bottom, as toasts and the
voice pills do, so this holds on every screen that sets it. Without a lift it stays at 38 px. On a phone nothing changed. The banner and a
voice pill still share one place and can cover each other.
