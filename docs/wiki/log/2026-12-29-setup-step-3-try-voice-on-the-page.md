## [2026-12-29] build | Setup step 3: try voice on the page

Once voice is ready, setup's Voice step has a circle to hold and talk, with the state, what was said and the real reply on the page
([setup](../pages/setup.md#trying-it)). The first reply shows that the CLI is signed in. A stop says why with its way on, and a refused
microphone has Try again and Type for now.

- `useVoiceIn` gives why it does not listen as a value (`failure`), and whether a tap started it (`tapped`). The shortcut's key-up no longer ends a hold of
  a button: Space held on the circle ended as a tap of Ctrl+Space ([voice in](../pages/voice-in.md#what-came-of-a-press)).
- After a stop, the notice starts the orchestrator on another CLI when only that one can start here. A failed start is forgotten once it runs, whoever started it.
- The pills leave out what the page shows (`useVoiceOnPage`).
- `OIDE_E2E_SETUP=<step>` opens setup in the e2e only ([testing](../pages/testing.md)).
- No new telemetry: `voice_press`, `setup_step_done` and `orchestrator_panel` already count it.
