## [2026-12-27] build | Stop gives waiting messages back

A message sent while the orchestrator worked waited for the turn's end, and Stop, Esc twice or a spoken "stop" threw it
away without a word. Now main gives what waited back to the browser tab or window it came from
(`orchestrator.event` `returned`), and the window puts it in the text box, in order and before anything typed there.
Nothing is sent until the person presses Send; what the orchestrator had read does not come back. Switching it off does the same,
and so does Stop while its session is renewed, a new agent takes over or its CLI starts again.

- With no window open the words wait in memory for the next one that asks for the status.
- A typed message that could not start the orchestrator is no longer held in main as well as in the text box.
- New telemetry event `orchestrator_words_returned` (a count bucket only).

Pages: [orchestrator](../pages/orchestrator.md#stop-gives-waiting-messages-back), [telemetry](../pages/telemetry.md).
