## [2026-12-14] build | Agents see artifact folders: artifacts_list folder path, artifacts_create folder

ADR 0053 amendment 2026-12-14. `artifacts_list` gives each artifact its folder path (`folder`, `""` at the root) and
`artifacts_create` takes `folder` (a `/` path made where missing with `ArtifactFoldersRepo.ensurePath`; refused with a
reason by `parseFolderPath`). Without it, the new artifact goes into the folder of the artifact the agent works on
(`ArtifactsBackend.parentArtifactOf`: the spec's `artifactId`, else the card's board), else the root. Agents cannot move or delete
folders. New event `agent_artifact_filed`. Artifact agents still create no artifacts (ADR 0017). Pages:
[mcp-server](../pages/mcp-server.md), [artifacts](../pages/artifacts.md), [screen-artifacts](../pages/screen-artifacts.md),
[telemetry](../pages/telemetry.md).
