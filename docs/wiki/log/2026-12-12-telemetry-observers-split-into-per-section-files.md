## [2026-12-12] build | Telemetry observers split into per-section files

`main/telemetry/observers.ts` was one switch over IPC command names (and one over agent event types),
so every new event landed in the same switch and the same test file as every other branch's. The
handlers now live in `main/telemetry/observers/<section>.ts` (agents, source-control, files, projects,
artifacts, settings, agent-events), named like the protocol catalogue's sections; each exports maps of
command, refused-command and emitted-event name to handler, which get `emit`, `error`, `now`, the options
and one shared state object (`observers/state.ts`). `TelemetryObservers` keeps its constructor and entry
points and only dispatches, so `index.ts` and the router did not change. The tests moved, unchanged in
substance, to `observers/<section>.test.ts` (fixtures in `observers/testing.ts`), and
`observers/sections.test.ts` fails when two sections handle the same command. No event changed.
Pages: [telemetry](../pages/telemetry.md) (Adding an event, Testing), [autopilot](../pages/autopilot.md).
