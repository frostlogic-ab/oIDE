## [2026-12-27] build | Writing to an agent and answering it from a phone

Card c_etdfsjdn36. On a phone Focus's message box left about 30px for the text, Enter always sent, a photo from the phone could
not be attached, and Sketch could not be closed.

- The message box has a full-width row, its tools a row below, and stays at the lower edge of the session. What the agent asks
  is scrolled into view above it; toasts sit above both.
- Enter on touch adds a line. It follows the pointer, not the width, so a narrow window with a mouse still sends.
- Photo from this device (web mode): a real file input, by the way of a pasted image. No telemetry event of its own: web mode
  sends none.
- Sketch covers the window on a phone; the `/` menu and the artifact picker fit above the keyboard (`lib/roomAbove.ts`).
- Pages: [screen-focus](../pages/screen-focus.md#writing-and-answering-on-a-phone), [web-mode](../pages/web-mode.md#not-in-web-mode),
  [phone](../pages/phone.md), [screen-artifacts](../pages/screen-artifacts.md#sketch), [desktop-shell](../pages/desktop-shell.md).
- Tests: `e2e/phone-focus.spec.ts` and new cases in the unit tests of the six components.
