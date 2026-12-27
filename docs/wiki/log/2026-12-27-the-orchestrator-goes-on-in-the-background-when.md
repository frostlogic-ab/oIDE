## [2026-12-27] build | The orchestrator goes on in the background when you click

One click, key press or scroll while the orchestrator drove refused its next change, and it asked whether to go on, many
times in one request. Now the window is the person's at once and the request goes on in the background
([ADR 0059](../../adr/0059-an-orchestrator-agent-the-person-talks-to.md), amendment 2026-12-27).

- A command that waited for the window runs instead of being refused, `cards_approve` too. Countdowns still ask.
- The banner says "You have the window. It goes on in the background.", with Show me again and Stop. It goes when the turn
  ends; the window stays put until Show me again or the next request, also in a later turn of the same request.
- A native file or folder dialog is refused meanwhile (`window-taken`): a picker, also when the click came during its
  countdown, and a design or video export that asks where to save.
- In the window, a pulse under way ends and a `ui.open` already on its way is dropped, so nothing moves after the click.
- Telemetry: `orchestrator_cards_approve` no longer has the outcome `paused`.

Pages: [orchestrator](../pages/orchestrator.md), [web-mode](../pages/web-mode.md), [telemetry](../pages/telemetry.md).
