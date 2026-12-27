## [2026-12-27] build | The orchestrator's failed steps say why and link to the fix

A refused step in the orchestrator's panel read "Could not: Changed Settings", with no reason and no link. It now reads
"Could not change Settings", shows the refusal's message under it (one line of plain text, at most 300 characters), and
links to where the person can fix it: the setting, project, board or agent. A refused landing or checks change opens that
block of that project. The contract tells the orchestrator to name a step only the person can do and open its exact
setting; other sentences were shortened to stay under its 11,500 characters. Telemetry: `orchestrator_panel` `fix-link`.
See [the orchestrator](../pages/orchestrator.md#the-top-bar-button).
