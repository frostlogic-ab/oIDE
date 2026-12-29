## [2026-12-29] build | The setup screen: steps, Skip and Back

First-run setup has its screen: route `setup { step? }`, the list of six steps and Ready with their marks, Back, Continue or Skip
this step, and Skip setup. It is the first screen that fills the window: `ScreenDef.fillsWindow` takes away the rail, the status
bar and a phone's bar. Each step is a file of its own with only its heading and intro; the step cards fill them.

- Whether a step is done is read from the real settings, CLIs, Vault and projects (`lib/setup/steps.ts`), so what was set elsewhere counts.
- A step is unknown until main has answered, so nothing is called skipped or newly done while oIDE starts.
- Setup counts as left however it closes, not only by Skip setup.
- The orchestrator has a feature file for it (`setup.md`), which took `setup.get` and `setup.update` over from `settings.md`.

Nothing opens the screen yet; `openSetup` is there for the entry points.

Pages: [setup](../pages/setup.md), [desktop-shell](../pages/desktop-shell.md), [telemetry](../pages/telemetry.md).
