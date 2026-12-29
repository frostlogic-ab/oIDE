# Protocol (`packages/protocol`)

The shared contract: Zod schemas (and their inferred types) that main, preload, renderer, agent-core,
the MCP server and extensions all import. Nothing else may redefine these shapes (CLAUDE.md,
Conventions). Rule: changes are **additive** (new optional or defaulted fields, new variants), never
renames or removals, so parallel work and stored data keep parsing. Source:
[../raw/build-brief.md](../raw/build-brief.md); related [architecture.md](architecture.md),
[storage.md](storage.md), [git-worktrees.md](git-worktrees.md), [artifacts.md](artifacts.md).

`src/index.ts` re-exports every module. Schemas are values (`AgentSpec.parse(x)`); types share the
name (`type AgentSpec = z.infer<typeof AgentSpec>`). Use `z.input<typeof X>` where defaults should
stay optional (for example `AgentSpecInput`).

## Modules

| File | Main exports |
| --- | --- |
| `agent.ts` | `Id`, `PermissionMode` (+ `PERMISSION_MODE_LABELS`), `Effort`, `WorkIn`, `ModelSlot`, `ModelStrategy` (`single` / `subagent-model` / `routed`), `ContextChip`, `AgentSpec` (everything Spawn collects), `AgentStatus` (+ `NEEDS_YOU`), `SubagentTier/Status/Info`, `TokenUsage`, `PermissionRequest/Answer`, `CheckResult`, `ReviewSubmission`, `TodoItem`, `DiffStat`, `AgentSummary` (the tile state; also persisted per agent; `mergeConflict` while resolving conflicts oIDE sent), `UserMessage` (incl. `merge-conflicts`, `ci-failure` and `check-failure`, built in main only: `agents.send` refuses them; delivered as a `user-text` with `origin: 'oide'`), `AgentVerification` (`AgentSummary.verification`, the verification gate, ADR 0036), `CheckFailureMessage` |
| `events.ts` | `AgentEvent`: discriminated union on `type` with `agentId`, monotonic `seq`, `ts`, optional `parentToolUseId`. Variants include init, user/assistant text, thinking, partial (never stored), tool-use/result, auto-denied, usage, result, status, permission request/resolved, todos, subagent, review-submitted, rate-limit, plan-usage, mode-changed, session-renewed, compact, subagent-task, background-tasks, stderr, exit, error, unknown. `AgentEventDraft` = event without `seq/ts/agentId` |
| `project.ts` | `Project`, `SyncState`, `WorktreeInfo`, `CommitInfo`, `OverlapWarning`, `MergePrediction` (`git.predictMerge`; `git.askToResolve` sends the conflicts to the agent), `FileDiff`, `ReviewComment`, `FileNode` |
| `settings.ts` | `Technique`, `FocusPreset`, `CustomModel`, `Settings` (claude, models, agents, techniques, permissions, ui), `.oide/` files `ProjectConfig` / `ProjectPermissions` / `ProjectTechniques` / `ProjectExtensions` (each with `version: 1`), `CliInfo`, `TESTED_CLI_RANGE`, `contextWindowFor()`, `MODEL_FAMILIES`, `KNOWN_MODEL_VERSIONS`, `resolveModel()` |
| `setup.ts` | First-run setup ([setup](setup.md), ADR 0070): `SetupState` (parses leniently), `StoredSetupState` (as on disk), `SetupUpdateInput` (strict), `applySetupUpdate`, `SetupStep` |
| `artifacts.ts` | `ArtifactKind`, `ArtifactMeta` (`artifact.json`), `ArtifactVersion`, `ArtifactUse`; interfaces `ArtifactContent`, `ArtifactsBackend` (what the MCP server calls), `ArtifactSource` (future sync) |
| `extensions.ts` | `ExtensionManifest` (package.json `oide` field), `MarketplaceEntry/Index`, `MARKETPLACE_CATEGORIES`, `ExtensionUpdate`, `InstalledExtension`, `CustomTool`, `CustomServer`, `ToolRisk` |
| `lsp.ts` | Files editor language servers (ADR 0019): `LspDocument` / `LspAt` / `LspSync` (inputs of `lsp.*`), `LspStatus` / `LspState` (none, untrusted, not-installed, starting, running, failed), `LspDiagnostic`, `LspHover`, `LspCompletionItem/List`, `LspSignatureHelp`, `LspLocation` (checkout-relative), `LspHighlight`, `LspSymbol`, `LspTextEdit`, the `lsp.diagnostics` / `lsp.state` event payloads and the limits (`LSP_MAX_TEXT` 4 MB, 500 diagnostics per file, 1000 completions, 500 locations). Positions are 0-based, UTF-16 |
| `ipc.ts` | `Commands` (renderer → main request/response pairs, input validated in main), `Events` (main → renderer streams), `Scope`, `OideBridge` (`window.oide.invoke/on`), channel names, `IpcResult` |
| `tool-summary.ts` | `summarizeTool(toolName, input)` (the short text of a tool call: a permission prompt's `summary`, an Auto block's `summary`), `splitClaudeMcpName` |
| `id.ts` | `Id` (the id of an agent, project, artifact or card). A leaf module so modules `agent.ts` imports can use it without an import cycle; `agent.ts` re-exports it. |
| `video-export.ts` | Export a design as a video ([video-export](video-export.md), ADR 0052): `VideoExportOptions` (strict), `VIDEO_EXPORT_LIMITS`, `VideoExportState` (`AgentSummary.videoExport`), `VideoExportFinish`, `VIDEO_EXPORT_PATHS`, `videoExportBrief`. Must not import `agent.ts`. Voices: `video-voices.ts` ([video-voices](video-voices.md)). |
| `orchestrator-topics.ts` | `topic_set`'s input, answer, limits and file, and the parts of the thread a topic has ([orchestrator](orchestrator.md#the-persons-topics)). |
| `orchestrator-handover.ts`, `orchestrator-wishes.ts` | The note a fresh orchestrator session starts from (`orchestratorHandover`, `HANDOVER_LIMITS`), and `wish_keep`'s input, limits and file ([orchestrator](orchestrator.md#the-handover-note)). |
| `orchestrator.ts` | The orchestrator ([orchestrator](orchestrator.md), ADR 0059): `OrchestratorSettings` (strict, no API key), `orchestratorContract`, `realtimeVoiceInstructions`, `ORCHESTRATOR_TOOLS`, the `orchestrator.*` IPC payloads (`OrchestratorThreadInput` / `OrchestratorThreadPage`: the panel's thread over every orchestrator agent, in pages) and `OrchestratorEvent`. `AgentKind` (`AgentSpec.kind: 'orchestrator'`) is in `agent.ts`. |
| `realtime-voice.ts` | The orchestrator's optional cloud realtime voice ([realtime voice](realtime-voice.md), ADR 0059 Decision 10): `RealtimeVoiceEvent` (`realtime.event`: audio to play, `audio-stop`, connection, fallback), `RealtimeFallbackReason`, the Settings notice and the fallback toast. Never a key or a transcript. |
| `research.ts` | Research records ([research](research.md), ADR 0056): `RESEARCH_LIMITS`, `ResearchDepth`, `RESEARCH_FILES`, `RESEARCH_SECTIONS`, `ResearchInfo` (`ArtifactMeta.research`), `ResearchSource`, `ResearchHandoffTo`, `ResearchDocType`, `researchTitle`, `researchSkeleton`, `researchBrief`, `researchPlanGoal`, `researchDesignBrief`, `researchDocBrief`. Imports only `id.ts` (`artifacts.ts` imports it). |

## JSON Schemas

`packages/protocol/schemas/oide-{config,permissions,techniques,extensions}.schema.json` describe the
`.oide/*.json` files for editors. Generated from the Zod schemas (input side) by
`pnpm --filter @oide/store gen:schemas`; a store test fails when they are stale.
`packages/protocol` is typechecked with `erasableSyntaxOnly` (no constructor parameter properties,
`enum` or `namespace`) because that script loads it with Node's strip-only TypeScript; see
[storage](storage.md).

## Additions log

Fields added after the first cut (all optional or defaulted):

- Git/store build (2026-11-24): `CommitInfo.body`; `FocusPreset.builtIn`; `Settings.models.versions`
  (family → `latest` or version) and `models.lastUsedStrategy` ("Custom (last used)"); `spawn.lastExtensions` (Spawn's last "Tools from extensions" picks);
  `Settings.permissions.defaults` (`editFiles` allow/ask, `shell` ask/allow, `network`
  ask/allow/block, from Settings > Permissions > Defaults); `MODEL_FAMILIES`,
  `KNOWN_MODEL_VERSIONS`, `resolveModel()`; `ArtifactContent`, `ArtifactsBackend`, `ArtifactSource`.
- Agent-core and extension work (same day, by those builds): `PermissionRequest.toolUseId`,
  `AgentSummary.planText/backgroundTasks/planUsage`, result `contextWindow/localCommand/apiErrorStatus`,
  event variants `mode-changed`, `compact`, `subagent-task`, `background-tasks`, `plan-usage`,
  `error.code`; `MarketplaceEntry.source`, `MARKETPLACE_CATEGORIES`, `ExtensionUpdate`,
  `InstalledExtension.disabledProjects/disabledTools`, extension/custom IPC commands
  (`extensions.updates/update/addFromGit`, `custom.importSelected/setHeaderToken`) and the
  `extensions.hostState` event. See those packages' pages for meaning.
- M7 release engineering (2026-11-24): `Settings.updates` (`channel` stable/beta, `checkAutomatically`;
  defaulted as a whole so older settings parse), `updates.ts` (`UpdateChannel`, `UpdateState`, `UpdateStatus`),
  IPC `updates.status/check/download/install` (install needs `{ consent: true }`) and the `updates.changed`
  event. See [packaging](packaging.md). 2026-11-27: `Settings.updates.downloadAutomatically` and
  `installOnQuit` (default true), `UpdateInstallTrigger`, `updates.install` takes an optional
  `from: 'header' | 'settings'` ([ADR 0018](../../adr/0018-updates-download-and-install-on-quit-by-default.md)).
- Conformance UX fixes (2026-11-24): `Settings.keybindings` (action → combos, default `{}`);
  `ReviewComment.side` and `review.addComment { side }` (`old` | `new`, default `new`), `side` on
  `review-feedback` comments; `permission-resolved.reason` (`quit`, `expired`); `AgentSummary.interruptedPermission`;
  `notify.kind` / `notify.requestId`. The `init.slashCommands` field is now filled by the parser.
- Integration (2026-11-25): IPC `settings.forProject { projectId } → { defaultMode, presetId, techniques }`, the
  project's effective Spawn defaults (`.oide/config.json` under trust, as launches use them).
- Trust from settings (2026-12-29): `projects.trust` takes an optional `ask: true`. With `trusted: true` main shows the native
  trust question first, and "Not now" is `declined`; without it nothing is asked ([security](security.md#workspace-trust)).
- Review by touch (2026-12-27): IPC `review.updateComment { commentId, body } → ReviewComment` rewords an unsent comment of the
  person's; `not_found` once it was sent or deleted ([screen-review](screen-review.md#on-a-phone)).
- Artifact agents (2026-11-27, [ADR 0017](../../adr/0017-artifact-agents.md)): `AgentSpec.artifactId`, `WorkIn`
  `artifact-folder`, `AgentSummary.artifactId` and `.effort`, event `model-changed { model, effort? }`, IPC
  `agents.setModel { agentId, model, effort? }` and `artifacts.startAgent { id, projectId?, text, attachments?, mode?,
  model? } → AgentSummary`, `PreviewPicked` / `PreviewPickerMessage` (the preview picker's postMessage protocol),
  telemetry `artifact_agent_started`, `artifact_agent_message`, `agent_model_changed`.
- Artifact commits (2026-11-29, [ADR 0026](../../adr/0026-artifact-agents-end-ready-for-review.md)): `ArtifactRepoState
  { committable, changes, folder?, branch?, reason? }`, IPC `artifacts.repoState { id } → ArtifactRepoState` and
  `artifacts.commit { id, agentId?, message? } → { commit, state }` (only the artifact's folder; `busy` while its agent
  works, `conflict` with nothing to commit or no repository, `git_failed`), telemetry `artifact_committed`.
- Agent CLI providers (2026-11-30, [ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md)): `AgentProvider` (`claude` \| `antigravity`),
  `AGENT_PROVIDER_LABELS`, `providerOf()`; `AgentSpec.provider` and `AgentSummary.provider` (unset = Claude Code);
  `Settings.antigravity { cliPath?, defaultMode, allowBypass, extraFlags, defaultModel? }` and `spawn.defaultProvider`
  (both defaulted, so older files parse); `CliInfo.provider` and `.models` (`CliModel { id, label }`), `TESTED_AGY_RANGE`,
  `AGY_DEFAULT_MODEL`; event `usage.totalsOnly` (ACP per-turn sums, never the context); IPC `providers.detect { provider,
  refresh? } → CliInfo`, `providers.openSignIn { provider, cols?, rows? }`, `dialog.pickCli { provider? }`,
  `artifacts.startAgent { …, provider? }`, event `providers.cliChanged`; telemetry `agent_spawned.provider`,
  `app_started.agy_found` / `agy_version`, model family `gemini`, setting keys `antigravity.*` and `spawn.defaultProvider`,
  settings section `antigravity`. See [antigravity](antigravity.md).
- Background commands (2026-12-14, [ADR 0054](../../adr/0054-stopping-an-agent-s-background-commands.md)):
  `BackgroundCommandInfo` / `BackgroundCommandStatus` (`running`, `done`, `failed`, `timed-out`, `stopped`),
  `BACKGROUND_OUTPUT_TAIL` (4096) and `AgentSummary.backgroundCommands` (default `[]`, so older summaries parse;
  `repairAgentSummary` drops a bad entry alone); `background-tasks.tasks` (`{taskId, taskType?, description?}`, only
  when every entry parsed); `subagent-task.taskType`, `.backgrounded`, `.outputFile`; `tool-result.exitCode` (Codex,
  agy) and `.backgroundTaskId` (Claude Code). Built by agent-core's `BackgroundCommandTracker`
  ([agent-supervisor](agent-supervisor.md#background-commands)).
- Auto mode blocks (2026-12-15): event `auto-denied { toolUseId, tool, summary }` (Claude Code's Auto mode classifier
  blocked the call; never a person's deny, a rule deny or a prompt denied at quit) and `AgentSummary.autoBlocked`
  (`AutoBlocked`: `{ count, last: { toolUseId, tool, summary, at } }`, set when a turn ends with a block the agent never
  got done, cleared by the person's next message or a mode change; never set for Codex or Antigravity agents).
  `summarizeTool` and `splitClaudeMcpName` moved from the MCP server's `rules.ts` to `tool-summary.ts` (the server
  re-exports them), so the block's `summary` is the permission prompt's text. Built by agent-core's parser and reducer
  ([agent-supervisor](agent-supervisor.md#status-derivation-reducer)).
- Research mode (2026-12-21, [ADR 0056](../../adr/0056-research-records-made-by-a-research-agent.md)): `research.ts`;
  `AgentPurpose` gains `research` (no Max running slot, one of its record's conversations); `ArtifactMeta.research`
  (lenient `ResearchInfo`); `ArtifactCreatedFrom` and `BoardPlanSource` gain `research`; IPC `artifacts.startResearch`
  (strict; never Bypass) → `{ meta, agent }`; telemetry `research_started` and `research_handoff`. See [research](research.md).
- Renewed sessions (2026-12-23): event `session-renewed { sessionId, previousSessionId }`, stored where the orchestrator
  went on in a new CLI session (`Supervisor.renewSession`): its context starts empty from there. Focus and the panel show
  nothing for it. `AgentSummary.freshSession` (only `true`): `sessionId` is such a Claude Code session that has taken no
  message yet, so it is started with `--session-id` again, never `--resume`; cleared by its first turn's `init`. See
  [agent-supervisor](agent-supervisor.md#a-new-session-behind-the-same-agent).
- Exact extension list (2026-12-22): `AgentSpec.extensionsOnly` (optional, only `true`). Without it, an empty
  `extensions` means every extension on for the project; with it, `extensions` is the exact list and an empty one means
  none. It only narrows (an extension off for the project stays off) and never touches custom MCP servers. Set by Spawn
  when every offered extension is unticked, kept by a schedule (`ScheduleSpec`), and set by main for an agent Autopilot
  starts from a project's list; `AgentsService.spawn` refuses it on every other path. Saved with the spec, so a resumed
  agent keeps it.
- First-run setup (2026-12-29): the commands `setup.get`, `setup.update` and `setup.claimOpen`, and the event `setup.changed`. See
  [setup](setup.md).
