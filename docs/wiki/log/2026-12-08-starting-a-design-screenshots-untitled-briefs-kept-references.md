## [2026-12-08] build | Starting a design: screenshots, untitled briefs, kept references, Figma check

Design usability review, "Starting a design" card. New artifact
([screen-artifacts](../pages/screen-artifacts.md#layout)):

- A drop of nothing but images, on the Artifacts grid or the dialog (another kind, or an empty Files
  import), opens New design with them attached to Start from instead of a Files import that could not
  take them.
- A design with a description or images needs no title (`derivedDesignTitle`: the description's first
  clause, else "Design from <image>"); Ctrl/Cmd+Enter creates from any field.
- Esc, × and Cancel ask "Discard this design brief?" while Start from holds a description, image or
  sketch.
- Start from images and sketches are kept in the design under `references/` (`artifacts.writeFiles`
  before the agent starts), and the brief names their paths, so later conversations still have them.
- A Figma frame link is checked before Retrieve: main runs the user's own `claude mcp list`
  (`artifacts.figmaConnector`, `services/figma-connector.ts`, `parseMcpList` in agent-core) and the
  dialog shows a missing, signed-out or failing connector with the fix, Check again and Retrieve
  anyway. Recorded as an amendment to [ADR 0047](../../adr/0047-figma-links-retrieved-by-agents.md);
  telemetry `figma_connector_checked` ([telemetry](../pages/telemetry.md)).
