# oIDE MCP server (`packages/mcp-server`)

oIDE's own MCP server, through which each agent's CLI asks for permission, submits work for review and
uses artifacts. It runs in the main process. The tool contract with the CLI was verified on 2.1.325
(see [cli-integration](cli-integration.md)); the supervisor side is in [agent-supervisor](agent-supervisor.md).
Artifacts storage: [artifacts](artifacts.md).

## Transport and security

- `@modelcontextprotocol/sdk` low-level `Server` over Streamable HTTP (stateless, JSON responses), bound to
  `127.0.0.1` on a random port (`start()`).
- One endpoint per agent: `http://127.0.0.1:<port>/mcp/<agentId>`, with a 32-byte random secret in the
  `X-Oide-Secret` header. `registerAgent` writes `<app-data>/agents/<id>/mcp.json` (mode 0600):

```json
{ "mcpServers": {
    "github": { "...": "extension / custom entries passed in" },
    "oide": { "type": "http", "url": "http://127.0.0.1:53121/mcp/agt-…", "headers": { "X-Oide-Secret": "…" } } } }
```

- Requests are refused with 401 (missing or wrong secret, constant-time compare), 403 (`Host` not
  `127.0.0.1:<port>` / `localhost:<port>`, or any `Origin` other than our own), 404 (unknown agent), 413
  (body over 16 MB; the SDK transport gets the same `maxRequestBodySize`, its own default is 4 MB), 503
  (shutting down). The CLI sends no `Origin`.
- Extra servers named `oide` (or with invalid names) are dropped so nothing can replace oIDE's entry.

## Tools

| Tool | Behaviour |
| --- | --- |
| `permission_prompt` | Input `{tool_name, input, tool_use_id?}` (+ `_meta["claudecode/toolUseId"]`). Creates a `PermissionRequest` (`perm-<uuid>`, summary like "Run npm test", `suggestedRule` like `Bash(npm test)`), calls `onPermissionRequest`, and **blocks** until `answer(requestId, …)` for that exact id. Returns text `{"behavior":"allow","updatedInput":…}` or `{"behavior":"deny","message":…}`. Optional `permissionTimeoutMs`; otherwise it waits for the user. `close()` and `unregisterAgent()` deny every pending prompt. An `AskUserQuestion` gets summary "Asks: <first question>", no `suggestedRule`, and its allow keeps only the user's `answers` (`acceptedInput`). |
| `submit_for_review` | `{summary, checks[{name, status, detail?}], pr?{title, body}}`; `pr` is the agent's PR draft, written to the project's PR conventions (template, title rules); a malformed `pr` is dropped, not refused; status words are normalized (`pass`/`ok` → `passed`, `fail`/`error` → `failed`, unknown → `warning`). `evidence?[{id, caption?}]` (at most 10): screenshots made with `capture_page`; main's `checkEvidence` refuses an id this agent did not capture (another agent's, a made-up one), and then nothing is submitted; an empty caption takes the one given at capture time. Calls `onReview`. |
| `capture_page` ([ADR 0039](../../adr/0039-evidence-screenshots-of-the-running-app.md)) | `{url, width?, height?, fullPage?, caption?}`. Listed only when a `CaptureBackend` is passed (the desktop app; web mode has none, so the tool is not offered). The URL must be `http://localhost`, `http://127.0.0.1` or `http://[::1]` with a port (`loopbackPageUrl`, checked here and again in main); width 200 to 2000, height 200 to 8000, caption up to 300 characters. Main (`PageCaptureService`) renders it in a hidden, sandboxed window with its own session and stores the PNG under `<app-data>/agents/<id>/evidence/`. Returns a text `{ok, id, width, height, next}` and the PNG as MCP image content. At most 20 per agent turn. Not pre-allowed: in the modes that ask it goes through the permission prompt, summary "Capture <url>". |
| `set_title` | `{title}`. The agent names its task. Calls `onTitle(title)` (optional handler) and returns its `{ok, title}` or `{ok:false, message}` (an MCP error result, never thrown). Without a handler it is refused. Auto-allowed (`--allowedTools`), summary "Set title". |
| `artifacts_list` / `artifacts_read` / `artifacts_write` / `artifacts_create` | Only listed when an `ArtifactsBackend` is passed. Every call is logged through `onArtifactUse({artifactId, agentId, op, ts})` (`list` uses artifactId `*`). Artifacts are also MCP resources `oide://artifacts/<id>`. `artifacts_list` items carry `importedFrom` and `brokenImport` when set. A design written or created may be HTML or React source ([ADR 0013](../../adr/0013-react-designs-with-a-bundled-offline-runtime.md)). Multi-file artifacts ([ADR 0014](../../adr/0014-multi-file-artifacts-retrieved-by-agents.md)) below. |
| `artifacts_read` | `{id, path?}`. Returns `{meta, content}` (the entry file's text); when `meta.fileCount > 1` also `files: ArtifactFile[]` (`{path, size, text}`). `path` reads one file: `{id, path, encoding, content}` for text or `{…, base64}` for binary, refused above 4 MB. Version 0 (a linked artifact with no files yet) returns `content: null` with `status: 'retrieving'` or `'retrieval-failed'` and a message (`noFilesYetMessage`, which quotes the failure reason). A `brokenImport` (an old link-only import) returns `content: null`, `status: 'import-has-no-content'` and `brokenImportMessage`: don't build from it; tell the user to press Update in oIDE (an agent then retrieves it) or drop the downloaded files. |
| `artifacts_write` | `{id, content?, files?, edits?, deletes?, entry?, note?}`, at least one of them. `edits` (at most 200) is `[{path?, oldString, newString, replaceAll?}]`: exact search and replace in a UTF-8 file of the current version (the entry when `path` is left out), applied in order with `applyTextEdits`; each `oldString` must occur once unless `replaceAll`, else the whole write is refused ("not found in index.html. Read the file again…", "occurs 3 times…"); a binary file, or a file also in `files`, `deletes` or replaced by `content`, is refused. The edited files join `files` in one `writeFiles` version. `content` alone is a new version of the entry file (as before); with `files` / `deletes` / `entry` it is one `writeFiles` version (`content` then replaces the entry, or the new `entry`). Each file is an `AgentArtifactFileInput`: `{path, content}` (UTF-8), `{path, base64}` or `{path, fromFile}` (exactly one), `path` an `ArtifactPath`. Returns `{ok, id, version, entry, files}`. |
| Artifact agents ([ADR 0017](../../adr/0017-artifact-agents.md)) | Main's backend (`mcpArtifacts`, `artifactOf`) lets an artifact agent write only its own artifact (`artifacts_write` on another id and every `artifacts_create` are refused with a reason) and always shows it its own artifact. Its writes need no prompt in Edit automatically / Auto / Bypass (`ownArtifactWrite` in the supervisor). |
| `artifacts_create` | `{title, kind, content?, files?, entry?, shared?}`, content or files. With `files` (and `entry`, else the default entry for the kind) the first version holds them all. `kind: board` without content starts from the default backlog. |
| `board_read` / `board_update` ([ADR 0022](../../adr/0022-kanban-boards.md)) | Listed when the backend has `readBoard` and `updateBoard`. `board_read {id, cardId?, column?}` returns the board with names (`boardForAgent`): columns with counts, properties with option names, cards in short; with `cardId` one card in full (body, comments, agents). `board_update {id, ops}`: `ops` is checked against `BoardOps` (at most 200; unknown operations never reach main) and applied by main in one version; returns `{ok, id, version, results}` (`results[i].cardId` for a new card). Refusals come back as error results with the reason. Main refuses raw writes of a board, agent links, and boards of other projects. Details: [kanban-boards.md](kanban-boards.md). |
| `agents_start` / `agents_list` ([ADR 0027](../../adr/0027-agents-start-agents.md)) | Listed when an `AgentsBackend` is passed and `agents.canStart(agentId)` (Settings › Agents › "Agents can start agents" on, the agent not started by an agent), never to a retrieval agent; a call when not offered is refused. `agents_start {goal, title?, mode?, model?, base?, card?}`: `goal` trimmed, 1 to 50 000 chars; `mode` one of default / acceptEdits / plan / auto (Bypass never reaches main); `model` an alias or id (no `custom:` slots); `base` main or mine; `card {boardId, cardId}`. Flow: main's `check` (every rule; a refusal is an error result with the reason and nobody is asked; a passed check holds a slot of the live limit until `start` or `release`), then oIDE's own permission prompt through the same pending-prompt path as `permission_prompt` (`ask`: tool name `mcp__oide__agents_start`, input `{title, goal, mode, model?, base?, card?}` as resolved by main, summary "Start an agent: <title>", no `suggestedRule`, so no "Always"; counts against `maxPendingPerAgent`; denies on quit or unregister, and is withdrawn when the CLI drops the call: the HTTP request closing before its answer, or the CLI's `notifications/cancelled` for that JSON-RPC id (POST bodies are read by the server, capped at 16 MB, and open `tools/call` ids kept per agent, since each request gets its own stateless Server), aborts it; pausing the agent denies its pending prompts too, so a late Allow starts nothing), in every mode, then `start(ctx, request, approved)` (checks again, never a looser mode than the approved one, and spawns). The user's Deny (`byUser`) is `release(…, 'denied')` with an error result telling the agent not to try another way; any other deny (cap, timeout, removal, quit, dropped call) is `release(…, 'abandoned')`. The CLI pre-allows the tool (`OIDE_SELF_ASKING_TOOLS` in agent-core `args.ts`). Returns `{ok, id, title, status, mode, branch?, linkedCard?, next}`. `agents_list {}` (read-only, pre-allowed): the caller's live started agents, newest first: `{id, title, status, mode, branch?, lastMessage? (600 chars), review? (2000 chars), pendingPermission?}`. |
| `review_diff` / `submit_verdict` ([ADR 0034](../../adr/0034-reviewer-agents.md)) | Only for a reviewer agent (`reviews.isReviewer(agentId)`, i.e. `spec.reviewOf`; the `ReviewsBackend` is main's `ReviewerService`). A reviewer is listed `permission_prompt`, `review_diff` and `submit_verdict` only, and every other oIDE tool is refused on the call ("not available to a reviewer agent"); an ordinary agent calling these two gets "Only a reviewer agent oIDE started can use this tool". It also never gets `agents_start`. `review_diff {}`: `formatReviewDiff` of the builder's diff: `=== path: status` then the patch, each patch cut at `REVIEW_LIMITS.diffFile` (40 000) characters and the answer at `diffTotal` (200 000), with a note where it cut, all between `<diff>` tags as data. `submit_verdict {verdict, summary, findings[{path?, line?, side?, severity, body}], criteria?[{index, met, note?}]}`: checked with `ReviewVerdictInput` (at most 50 findings, 30 criteria answers, a note cut at 2000 characters), `normalizeVerdict` makes any blocker or major finding, or any unmet criterion, a `fail`, accepted once per agent (a second call is refused). When the review has acceptance criteria, main refuses a verdict without exactly one answer for each of 1 to N (`criteriaAnswersProblem`: "…criterion 4 is not answered. Answer criteria 1 to 4 in criteria: [{ index, met, note? }]…"); a refused verdict is not recorded, so the reviewer calls again, and main (`ReviewerService.submitVerdict`) checks the caller against `reviewOf` again. Returns `{ok, verdict, findings, next}`. See [verification](verification.md). |
| `artifact_retrieval_add_files` | `{id, files}` (1 to 500 `AgentArtifactFileInput`). Listed only when `backend.isRetrievalAgent(agentId)`; main (`ArtifactRetrievalService.addFiles`) refuses any agent but the artifact's `retrieval.agentId` while `status` is `retrieving`. Stages the files (a path given again replaces it); returns `{ok, staged, files, bytes}` (totals so far). |
| `artifact_retrieval_finish` | `{id, ok, reason?, entry?, title?, kind?}`. Same caller check. `ok: true` commits the staged files as one new version (`{ok, status: 'ready', version, entry}`), or reports why oIDE could not use them (`isError`, status `failed`); `ok: false` records `reason` (`{status: 'failed', error}`). Either way the agent is told to end its turn. |

## API

```ts
const mcp = new OideMcpServer({ appDataDir, artifacts?, agents?, onArtifactUse?, permissionTimeoutMs?, port?, log? });
await mcp.start();                                   // { port }
await mcp.registerAgent(agentId, { onPermissionRequest, onPermissionResolved, onReview, onTitle? }, extraServers?, { projectId? });
                                                     // → { agentId, url, secret, mcpConfigPath, env, acpServers }
await mcp.requestPermission(agentId, toolName, input, toolUseId?, signal?)  // ACP agents: same prompt, → {behavior}
mcp.answer(requestId, permissionAnswer)              // false unless requestId is exactly pending (and matches answer.requestId)
mcp.pendingRequests(agentId?)
await mcp.unregisterAgent(agentId)
await mcp.close()                                    // deny pending, stop listening (call on app quit)
```

`ArtifactsBackend { list(ctx, {kind?, query?}); read(ctx, id) → {meta, content}; write(ctx, id, content, note?); create(ctx, {title, kind, content?, location?, files?, entry?}); files?(ctx, id); readFile?(ctx, id, path); writeFiles?(ctx, id, {content?, files?, deletes?, entry?, note?}); isRetrievalAgent?(agentId); retrievalAddFiles?(ctx, id, files); retrievalFinish?(ctx, id, {ok, reason?, entry?, title?, kind?}) }`
with `ctx = { agentId, projectId? }`. Main implements it (`mcpArtifacts` in `apps/desktop/src/main/services/core.ts`) over the
artifacts store: SEC-26 visibility, `fromFile` resolved against the calling agent's own worktree (never in the store),
and the retrieval tools routed to `ArtifactRetrievalService` ([artifacts](artifacts.md)).

`AgentsBackend { canStart(agentId); check(ctx, StartAgentRequest) → StartApproval {title, mode}; release(ctx, request, 'denied' | 'abandoned'); start(ctx, request, approved?) → StartedAgentInfo & {linkedCard?}; list(ctx) → StartedAgentInfo[] }`
is main's `AgentStarterService` (agents starting agents, [ADR 0027](../../adr/0027-agents-start-agents.md)); the
rules it applies are in [agent-supervisor](agent-supervisor.md#agents-started-by-agents).

`OideMcpServer` is the supervisor's `PermissionBroker` (structural match; this package does not depend on agent-core).

**ACP agents** (Antigravity, [ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md)): `registerAgent` also returns
`acpServers`, the same servers in ACP `session/new` form (`oide` first as `{type:'http', url, headers:[{name:'X-Oide-Secret',
value}]}`, `` placeholders filled from the agent env in command, args, env, url and headers (a url or command
keeps a placeholder it has no value for), SSE entries left out). They travel over the agent's stdin, so the secret is
never on disk or in the agent's env. A stdio server started through the launcher gets the handshake secret in its own
env entry (the launcher authenticates with it and removes it from its child); its own secrets stay in oIDE. `requestPermission` turns agy's `session/request_permission` into
the same pending prompt as `permission_prompt` (exact-id `answer`, `maxPendingPerAgent`, deny on unregister or close,
`signal` = the turn was cancelled). agy names oIDE's tools `mcp_oide_<tool>`; `summarizeTool` / `suggestRule` know agy's
own tools (`run_command` → `run_command(<command>)`, `read_file`, `write_file`, `edit_file`). agy's MCP client sends
`server/discover` and probes `/.well-known/oauth-protected-resource` first; the server answers both and agy then
initializes normally (verified with the real agy, `test/conformance/real-agy.test.ts`).
