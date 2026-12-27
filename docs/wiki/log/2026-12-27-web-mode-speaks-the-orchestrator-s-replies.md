## [2026-12-27] build | Web mode speaks the orchestrator's replies

In web mode the orchestrator's replies, `say` lines and countdowns are now spoken in the browser
([voice out › Web mode](../pages/voice-out.md#web-mode), ADR 0061 amendment 2026-12-27). Voice out, voice in and voice
setup have separate availability; only voice out is on. Each line plays in one tab (the one used last), waits for a line
that still plays in another tab, and ends when its tab closes. A reply the browser blocks (autoplay) is dropped with a
notice, and the next one plays after a click.
