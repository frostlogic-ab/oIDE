## [2026-12-08] build | Design rules: a style guide every design agent follows

A design can name its **Design rules**: a doc artifact or a file of its project (relative to the project root,
an existing file whose real path sits inside it), or None. A project has a default in `.oide/config.json`
(trusted projects), set in Settings › Projects › Designs; a design's own choice wins and None turns the
default off. Stored as `ArtifactMeta.designRules` in `artifact.json` (lenient: an invalid value from a clone
is dropped). At each launch of an artifact agent main resolves the rules again (`services/design-rules.ts`)
and `artifactContract` adds one line telling the agent to read them first (`artifacts_read` for a doc, Read
for a file), follow them in every change and flag a request that goes against them. The Agent panel of a
design shows a Design rules row ("Follows design-system.md", Change…, None) with a picker of docs and the
project's Markdown files. Telemetry: `artifact_design_rules_set` (source, project_default), never the path.

Pages: [artifacts](../pages/artifacts.md#design-rules), [screen-artifacts](../pages/screen-artifacts.md),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
