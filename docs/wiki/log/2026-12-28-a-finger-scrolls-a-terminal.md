## [2026-12-28] build | A finger scrolls a terminal

xterm 6 follows only the mouse wheel and its scrollbar, so on a phone earlier output could not be read. By touch a vertical swipe over a
terminal now scrolls its scrollback with the finger (`components/terminal/touchScroll.ts`); a full-screen program gets it as arrow keys, or
as the wheel when it asked for the mouse. Taps, long presses and the mouse are as before. No telemetry: it would answer no product question.
Tests: `TerminalView.test.tsx`, `phone-terminal.spec.ts` (scrollback, `less`, wheel reports). Updated [phone](../pages/phone.md#terminals).
