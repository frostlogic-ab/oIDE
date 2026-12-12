## [2026-12-12] build | Artifact agent: attach other artifacts to the first message

The Agent panel's start composer (no agent yet, or New conversation) gets **Attach artifact** next to Attach
file and Sketch, using the shared `ArtifactPicker`; picked artifacts show as chips and the first-message draft
keeps them. `artifacts.startAgent` takes `context` (artifact chips only, at most `MESSAGE_ARTIFACT_LIMIT`);
`ArtifactAgentService.start` resolves each from the store, drops the conversation's own artifact and refuses
one of another project or a repo artifact of an untrusted project (`invalid_input`), then spawns with it as
`context` so the first message lists them with `artifacts_read` / `board_read` instructions. Starting a design
from "this doc and that board" no longer needs a second message. Telemetry: `artifacts_attached` gains
`where: 'artifact_start'`.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [artifacts](../pages/artifacts.md),
[telemetry](../pages/telemetry.md).
