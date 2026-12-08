## [2026-12-08] build | Write the design rules from the project's code

The Design rules picker (a design's Agent panel and Settings › Projects) has **Write them from the project…**:
`artifacts.writeDesignRules` creates a doc "Design rules" in the project's repo location, sets it as the
project's default (`.oide/config.json`, trusted projects only) and starts its doc agent with a fixed goal
(`WRITE_DESIGN_RULES_GOAL`): read the Tailwind config, CSS custom properties, theme files and shared UI
components; write colours with names and hex values, type, spacing, radii, shadows and the main components,
each with the file it came from, and nothing it did not find. From a design's picker, that design then
follows the default. Disabled with the reason when the design has no project or the project is not trusted;
if the agent cannot start, the doc is deleted and the previous default put back. Saving a project's default
moved into `saveProjectDesignRules` (`services/design-rules.ts`), shared with `settings.saveProjectDesignRules`.
Telemetry: `artifact_design_rules_set` gains source `generated`.

Pages: [artifacts](../pages/artifacts.md#write-them-from-the-project), [screen-artifacts](../pages/screen-artifacts.md),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
