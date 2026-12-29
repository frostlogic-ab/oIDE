# Extensions

An oIDE extension is an npm package with an `oide` manifest in its `package.json`
([build brief, Extension system](../raw/build-brief.md)). Its main job is to give agents tools
through MCP servers; it can also add commands, panels, settings, themes, techniques, artifact
types, languages and deploy targets. oIDE's own Git, Browser preview, accent themes and Languages ship as
extensions in `extensions/`, so the API is used from day one. Marketplace, install and Add custom
are on [marketplace.md](marketplace.md).

## Packages

| Package | What it holds |
| --- | --- |
| `packages/extension-api` (`@oide/extension-api`, published to npm) | Types for authors: `activate(ctx)` / `deactivate()`, `ExtensionContext`, `defineExtension`, `API_VERSION` (1.1.0; `^1.0.0` manifests still load). No runtime dependencies. `tsc -p tsconfig.build.json` builds `dist/`; `publishConfig.exports` points npm at `dist/` while the repo uses `src/` (ADR 0002). |
| `packages/extension-host` (`@oide/extension-host`) | Manifest loader, registry, installer, MCP config, host process and client, custom tools, OAuth, loopback proxy, developer mode. |
| `extensions/*` | Built-ins: `@oide/ext-git`, `@oide/ext-browser-preview`, `@oide/ext-languages`, `@oide/ext-themes`, `@oide/ext-spannercg` (off by default). |
| `tools/marketplace-index` | Index validation and the bundled offline index. |

## Manifest (`manifest.ts`)

`loadManifest(dir)` reads `package.json`, validates it with the protocol's `ExtensionManifest`
schema plus extra rules (semver `version`, valid `engine` range, server names `[A-Za-z0-9_-]`,
unique panel and command ids, known activation events), checks `engine` against
`ENGINE_VERSION` (= `API_VERSION`) with a small built-in semver (`semver.ts`), and resolves
every path inside the package: `main`, panel and artifact-type entries, MCP server commands and
script args, language servers. Absolute paths, `..` segments and symlinks that resolve outside the
package are rejected (`ManifestError` code `path-escape`); referenced files must exist. Contributed
commands imply `onCommand:<id>` activation.

An MCP server's `command` may instead be exactly `${setting:<key>}`: the program comes from one of
the extension's own settings, so a person can point agents at a CLI that is not on PATH (Settings ›
Extensions). The key must be in `contributes.settings`, of type `string` and not `secret` (the
command is written to the agent's `mcp.json` on disk), and the placeholder must be the whole command;
otherwise the manifest is refused (`invalid`). The setting's default is checked like a fixed command
(a path is made absolute inside the package; `..` and absolute paths are refused) and becomes the
loaded server's `command`, `''` without a default; the key is `commandSetting`. `effectiveMcpCommand`
gives the program that runs: the stored value (`commandSettingValue`: a program name or an absolute
path, never a relative one, which would resolve in the agent's worktree), else that default.

Args and env values are fixed, except one placeholder: `${project.path}` (`PROJECT_PATH_PLACEHOLDER`), the main checkout
of the agent's project, for a server that serves a project rather than the agent's worktree. It must be the whole
argument or value; `parseManifest` refuses it inside a longer one or in `command`, and refuses any other `${project.…}`
name. A server may also have `instructions` (at most 2000 characters): text for the system prompt of the agents that get it.
With `alwaysLoad: true` Claude Code agents get its tools from the start, not deferred behind `ToolSearch`. Both are for built-ins only.

Setting such a value from Settings › Extensions (`ExtensionsService.setSetting`) asks natively
with the exact program first, like the CLI path (SEC-07); the first-run dialog for an unreviewed
extension shows the program that would run and the setting it comes from.

## Registry (`registry.ts`)

`ExtensionRegistry` keeps the installed list through an injected `ExtensionRepository` (the
store's SQLite repo) and discovers built-ins from `builtinDirs` (the repo's `extensions/` in dev,
`<resources>/extensions` when packaged). Built-ins are on globally by default, reviewed, cannot be
removed; their enable state is persisted like any other record. A built-in whose manifest sets
`oide.defaultEnabled: false` is discovered off (for one that starts an MCP server or needs a CLI most
people lack); once turned on, the stored record keeps it on across restarts. The field is ignored
for Marketplace and folder extensions, which always start off.

Enable state per extension: `enabledGlobally`, `enabledProjects`, `disabledProjects` and
`disabledTools`. For a project the order is: turned off in the project → on in the project → the
project's `.oide/extensions.json` (name → version range; read through an injected
`ProjectExtensionsReader`, ignored for untrusted projects, and never applied to folder or git
extensions) → global. `missingForProject` lists team-requested extensions that are not installed.
`onChange` feeds the `extensions.changed` event.

The installed records do not show what a team file turns on, so a window asks main: `extensions.enabledFor`
(`{ projectId }` → ids, from `registry.enabledFor`). `useProjectExtensions` (`renderer/src/extensions/`) reads it with the
records, again on `extensions.changed` and when the project or its trust changes; Spawn's preselection, Focus's Agent tools
and [Autopilot's allow list](autopilot.md#the-extensions-a-start-may-use) use it. The Marketplace's
[per-project boxes](screen-marketplace.md#data-flow) read the same command for every open project.

`add` refuses (`ExtensionConflictError`, IPC `conflict`) a record whose name is already installed
from another source, or from another folder or git URL (SEC-13): a folder extension named like a
marketplace one would otherwise take over its `ext:<name>/` secrets and team enablement. Uninstall
first; that deletes the secrets (prefix `ext:<name>/`, so `foo` never takes `foo-bar`'s).

Turning on a folder or git extension for the first time (`ExtensionsService.setEnabled`) shows a
native confirmation in main that lists the host code, MCP server and language server command lines
and the declared capabilities (marked "not enforced"). The answer is kept per extension and folder
(ui kv `ext-run-confirmed:<id>`); declining returns `forbidden`. `addFromGit` asks natively, naming
the URL, before it clones.

## Risk labels and agent config (`mcp-config.ts`)

`buildMcpConfig` produces, for one agent in one project, the `mcpServers` for `--mcp-config`, the
`allowedTools` and `disallowedTools` lists and the env for secrets:

- `read` tools of enabled extensions and custom servers are pre-allowed; `ask` tools never are, so
  they always prompt on the tile; turned-off tools are disallowed.
- `effectiveToolRisk`: tools of folder and git extensions are always `ask`, whatever their manifest
  says (SEC-15). `ExtensionsService.agentConfig` applies it to the tool refs agent-core turns into
  `--allowedTools`. Marketplace labels are trusted because the installer checks them against the
  index; a custom server's `read` label needs a native confirmation when it is saved.
- Tool names are `mcp__<server>__<tool>` with characters outside `[A-Za-z0-9_-]` replaced by `_`
  (verified on CLI 2.1.325, see [cli-integration](cli-integration.md), "MCP tool names": `db.schema` → `mcp__postgres__db_schema`).
- The server name `oide` is reserved for oIDE's own MCP server; duplicate names are skipped with a
  warning.
- `usesStoredSecret(server, projectId, trusted)` says whether an agent gets a token or variable of a custom server from oIDE. When
  the person moved those into [the Vault](vault.md#where-an-mcp-servers-tokens-are-securitymcp-tokensts) and it is locked, such an agent waits in the queue; `resolveAgentMcpConfig` would throw `SecretsLockedError`.
- Custom stdio servers get `${OIDE_MCP_<SERVER>_<KEY>}` placeholders; the values come back in
  `env` for the spawn and never touch the generated `mcp.json`. Servers saved to the project's
  `.mcp.json` are left to the CLI (it reads that file natively) but still get their allow/deny
  lists and env, and are skipped entirely in untrusted projects.
- Remote servers with OAuth or header tokens point at the loopback proxy with the agent's secret
  header ([marketplace.md](marketplace.md#loopback-proxy)).
- `${project.path}` becomes `projectPath`, which `ExtensionsService.computeConfig` takes from oIDE's own project list, so
  every agent of a project gets the same one, in a worktree or not. It is replaced once and nothing else in the path is
  read. The CLIs (and `acpServers`) expand `${VAR}` in their MCP config, so a checkout whose own path contains `${` goes in as
  `${OIDE_PROJECT_PATH}`, with the path in the env. Without a known project the server is left out with a warning.
- `instructions` of a server in the config come back as `{ server, text }` and go first in the system prompt, before the contract and techniques
  (at the end, agents rarely acted on it: 2 of 71 Autopilot agents called spannercg): Claude Code (`args.ts`), Antigravity (`acp/launch.ts`) and Codex (`codex/launch.ts`), through
  `SettingsProvider.extensionInstructions`. Built-ins only: for any other source they are ignored with a warning, because
  the text steers agents. Reviewers, planners, triage agents and the orchestrator get no extension server and no text.
- SpannerCG's `instructions` say that the index is ready and to start with `spannercg_explore`, so `computeConfig` adds them only when
  the project's state is `ready` or `shared` and that tool is not turned off (`canExplore`). The server and its tools are there either
  way. The state is also `busy` while a routine sync waits or runs: an agent started at that moment gets neither this text nor
  [Autopilot's line](autopilot.md#the-start), and does not get them later in the same launch. `ExtensionsService.codeIndexReady`
  answers the same question for Autopilot.
- `alwaysLoad` of a built-in server goes into the agent's `mcp.json`, also when the server starts through oIDE's launcher
  ([what the CLI does with it](cli-integration.md#tools-loaded-from-the-start-alwaysload)). For any other source it is
  ignored with a warning: a loaded tool takes up context in every agent. Only spannercg asks for it. `acpServers` leaves it
  out, so Antigravity and Codex get the same servers as before.
- A `${setting:<key>}` command runs `effectiveMcpCommand`: the stored value, else the resolved
  default; with neither, or with a stored relative path, the server is left out with a warning.
  `resolveAgentMcpConfig` reads only stored values through `settingsGet` (`ExtensionsService.agentConfig`
  reads the store Settings › Extensions writes, without the raw default), so a changed path reaches
  new agents; running agents keep the server they started with. A secret setting never fills a command.

## Host process (`host-process.ts`, `host-client.ts`)

Each extension with host code (`main`) runs in its **own** utility process, started on its first
activation event (`onStartup`, `onAgentSpawn`, `onCommand:<id>`, or `*`). One process per
extension means main knows who is calling from the channel itself, so one extension cannot claim
another's identity to read its secrets (build brief: secrets scoped per extension). Host processes
get an allow-listed env, never the full environment.

`ExtensionHostClient` takes a `fork(path, opts)` function: `utilityProcessFork(utilityProcess)`
in Electron, `nodeFork()` in tests and plain Node (`HOST_PROCESS_ENTRY` is the TypeScript entry;
the desktop build emits its own bundle and passes `entry`). It implements the extension API over
the channel by calling an injected `HostServices`; `createHostServices` is the default
implementation (settings namespaced `extensions:<name>:<key>`, a separator package names cannot
contain; secret ones in the SecretStore under `extension/<name>/<key>`, which stay there and never go to [the Vault](vault.md#system-entries); agents, events and
`artifacts.read` limited to projects where the extension is enabled, project-less artifacts
readable by any running extension).
Commands run with a timeout; panel ids are checked against the manifest. On a crash the client
emits `reloading` with the extension's panel ids (`extensions.hostState`), restarts with
exponential backoff (500 ms → 30 s) and gives up as `failed` after 5 crashes in 2 minutes. A command
or panel message that waits for that restart gets its outcome, and fails ("host stopped") when the
extension is disabled, restarted or disposed during the backoff instead of hanging (2026-11-29).

**Projects** (API 1.1.0, `ctx.projects`). `list()` and `onChange` go through `HostServices.listProjects`,
which keeps only projects where the extension is on (untrusted ones with `trusted: false`).
`ExtensionsService` calls `dispatchProjectsChanged` on every registry change, `ProjectsService.onListChanged`
(runs once `list()` shows the change; `onRemoved` runs before) and an edit of `.oide/extensions.json`; the
client sends an extension its list only when it differs from the one it was last told, so a change in
a project where it is off is silent. Lists are read and sent in order per process.

`onFilesChanged`: `GitService.onCheckoutChange` passes the absolute paths the [file watcher process](reliability.md#the-file-watcher-process) reported (null
when it lost events or was replaced, and again once [it watches again](git-worktrees.md)), and `ExtensionsService.checkoutChanged` keeps only the main checkout of a trusted
project (SEC-03, checked again when the batch goes out), makes them relative with `/`, drops paths of
other projects, agents' worktrees or oIDE's user data nested in that folder, and sends one batch per 500 ms
(`FILES_BATCH_MS`), `paths: null` over 1,000 (`MAX_CHANGED_PATHS`). `canSeeProject` decides per extension.

**Own folder**: `ctx.extension.storagePath` is `<userData>/extension-data/<name>-<hash of name>`, made just
before the process starts, deleted on uninstall (like the secrets, so another extension of that name
inherits nothing).

**Turned on while oIDE runs**: `syncHost` runs on every registry change and calls `activateStopped('onStartup')`,
which starts extensions that list `onStartup` (or `*`) and are not running: just turned on, or stopped by an
update. A running one is not restarted by a second project, and a failed one is not retried. An extension
turned off and on again while its process is still stopping starts once that process has ended.

`host-process.ts` only has `node:` and type-only imports so Node can run it directly.

**Asking the person** (`ctx.ui`, API 1.1.0, 2026-12-22). `ctx.ui.confirm` goes over the channel as `ui.confirm` to
`ExtensionDialogs` (`main/services/extension-dialogs.ts`), which checks the field limits, adds the extension's name and
calls `confirmNative`. One dialog per extension: the next question waits for the last. While any is open or waiting, the
clocks of that extension's commands (`CallClock`, 15 s) stand still, also for a command started meanwhile; the activation
timeout does not. Each run of the host code has its own `AbortController`: when it stops or crashes, waiting questions are
never shown and the answer of an open one is dropped (the dialog itself stays until the person closes it).
`ctx.ui.openExternal` opens https pages in the system browser. Rules: [security](security.md).

## Status (`ctx.status`)

Host code says what it is doing with `ctx.status.set({ projectId?, state, text, detail?, progress?, actions? })`
and `ctx.status.clear(projectId?)` (API 1.1.0). `state` is `working`, `ok`, `attention` or `error`.
`ExtensionStatuses` (`apps/desktop/src/main/services/extension-status.ts`) keeps the latest one per extension
and project, in memory only.

- **Checks** (`ExtensionStatusInput`): text 1 to 200 characters, detail up to 2000, progress 0 to 1 (rounded to
  whole percents), up to three actions that name the extension's own commands. A project counts only where the
  extension is on. Anything else rejects; oIDE never shortens the text.
- **Order.** Every change goes through one queue, so quick `set` calls keep their order and none lands after the
  extension was turned off. An identical status emits nothing.
- **Dropped** when the extension is turned off (or off for that project), its process is stopped, or the project
  is removed. A crash drops `working` ones only. A host that failed for good loses them all and gets one overall
  error, "Stopped after an error", with **Restart** (`oide.restartHost`, which no extension can offer).
- **IPC.** `extensions.statuses` (a window reads it when it loads), the event `extensions.statusChanged`, and
  `extensions.runStatusAction { extension, projectId?, command }`. Main runs a command only if the current status
  offers it, and passes `{ projectId, projectPath, projectName }` from its own project list. The orchestrator's
  call waits for the countdown (`CONFIRM_COMMANDS`).
- **Shown** by `renderer/src/extensions/statuses.ts` and `ExtensionStatusView.tsx`: lines under the extension's
  name in Settings › Extensions; one icon per project row in the Projects sidebar (the most urgent of `error`,
  `attention`, `working`; nothing for `ok`; a click opens Settings › Extensions); and one toast when a status
  turns to `error` or its error text changes, with the first action. The toast goes when the error is over.
  In a line, the text keeps at least 60% of the width (280 px in a narrow one): buttons that do not fit beside it go
  together to a row below, and wrap there.
- An error from before any window was open is marked `unseen`, so the first window shows its toast.
- Telemetry: `builtin_extension_status` ([telemetry](telemetry.md)).

The browser mock shows examples with `?extstatus=demo`.

## Project state (`ctx.menus`)

A `contributes.menus` entry with `when: [<state>, …]` shows only for projects in one of those states; without `when` it
always shows. `danger: true` gives it the menu's danger style. State names (`ProjectStateName` in the protocol) are
lower-case letters, digits and single dashes, at most 40 characters; an empty `when` or a malformed name refuses the manifest.

- **Set** by host code: `ctx.menus.setProjectState(projectId, state)` (API 1.1.0). Refused for a malformed name, a project
  where the extension is off and one oIDE does not have.
- **Stored** by main (`ExtensionsService`) in the `ui_state` table under `ext-project-states:<name>`, so the menu is right after a
  restart, before host code runs. `none` is the same as no state and is not stored. Dropped when the project is
  removed (`projectRemoved`) or the extension uninstalled; turning the extension off keeps it.
- **IPC.** `extensions.projectStates` (a window reads it when it loads) and the event `extensions.projectStateChanged`
  (`none` when dropped). An unchanged state emits nothing.
- **Shown** through `projectMenuCommandsFor` (`renderer/src/extensions/model.ts`), read when the menu renders.
- **For display only.** `runProjectMenuCommand` does not look at the state: it can change between opening the menu and
  clicking, so the command handler checks for itself.

## Host process limits

The utility process is separation, not a sandbox (SEC-14): host code has full Node (files, network,
child processes) as the user. Node's permission model would map `fs` and `spawn` to
`--allow-fs-*` / `--allow-child-process`, but Electron 45's utilityProcess ignores `--permission` in
`execArgv` (checked on 45.4.1: `process.permission` is undefined and reads, writes and spawns
succeed), and `child_process.fork` of the Electron binary needs the RunAsNode fuse, which is off.
So capabilities stay consent text, and the Marketplace copy says they are not enforced.

## UI contributions

Every v1 contribution point reaches the product. Security details: [security](security.md#extension-panel-isolation).

| Point | Where it shows | How it works |
| --- | --- | --- |
| `panels` | `inspector`: a tab in Focus's inspector, for agents in projects where the extension is on. `screen`: a full screen (route `extension`), with a letter button in the rail under the top group. Both also get "Open <title>" in Ctrl K. | `<iframe sandbox="allow-scripts">` on `oide-ext://<hash of name>/<entry>` (`ExtensionFrame.tsx`), served by main from the extension folder with a no-network CSP (`services/extension-ui.ts`). Inspector frames mount on first view and stay mounted while hidden. |
| panel ⇄ host | `ctx.panels.postMessage` / `onMessage` / `open` | Panel → `parent.postMessage(data, '*')` → renderer bridge (`extensions/panelBridge.ts`, checks `event.source`) → `extensions.panelMessage` → main (extension on, panel declared, JSON ≤ 256 KB) → `ExtensionHostClient.sendPanelMessage`, which starts stopped host code first (internal event `onPanel:<id>`). Host → `extensions.panelMessage` event → every loaded frame of that panel (queued until it loads). `ctx.panels.open` → `extensions.panelOpen` event → Focus tab for that agent (or the agent already in Focus), otherwise full screen. The app sends `{ type: 'oide:context', agentId, projectId, worktreePath, branch }` when a frame loads; `oide:*` messages never reach host code. |
| `commands` | Ctrl K, grouped under the extension | `extensions.runCommand` in the host. In Focus the argument is `{ agentId }`. A command that a project's menu shows for some states only (`when`) is left out: it needs that project. Only extensions that are on somewhere are listed. |
| `settings` | Settings › Extensions | `extensions.settings` / `extensions.setSetting` (type-checked; `extensions.settingChanged` event). Secret fields are password inputs; values go to the keychain (`ext:<name>/<key>`) and never come back, only `hasValue`. Clear on a secret field asks "Clear <key>?" first and toasts "Cleared <key>". Text fields save on blur; a field the user has edited keeps its text when the section reloads (a late load or `settingChanged`), and follows the saved value only while unedited. Host code reads them with `ctx.settings.get`. |
| `themes` | Settings › Appearance lists the themes of extensions that are on (falls back to the canvas's four accents); "Next accent colour" in Ctrl K | The choice is stored as `ui.accent` (the theme's `accent` token). `extensions/store.ts` `applyTheme` sets allow-listed tokens: `accent`, `accent-contrast` (→ `--color-on-accent`), `link`, `link-hover`, `#rrggbb` only. |
| `techniques` | Spawn agent › Advanced techniques, and a read-only "From extensions" list in Settings › Techniques | Main appends them to `settings.techniques` and to the supervisor's technique list as `ext:<name>:<id>` with `extension` = display name, off by default. Editing or deleting one is `forbidden`; a settings file cannot mark its own techniques as an extension's. |
| `menus` | The Projects sidebar's right-click menu (`context: 'project'`), under its own separator above Remove, in projects where the extension is on | `extensions.runProjectCommand({ commandId, projectId })`: main finds the extension whose `menus` names the command, checks it is on for the project (else `not_found`) and that no other extension owns the id in the host, then calls `host.runCommand(commandId, [{ projectId, projectPath, projectName }])` with the path from its own project list. Manifests whose `menus` name a command missing from `commands` are refused. The result toasts like a deploy target's (`deployResultText`), or with `{ openSettings: true }` opens Settings › Extensions at that extension (route param `extension`); a status button's command can do that too, and a `message` beside it is toasted (`runStatusAction`); `extension_project_command_run` counts it (builtin, ok/error). `when` and `danger`: [Project state](#project-state-ctxmenus). |
| `deployTargets` | Review's summary column, above Open pull request | `extensions.runDeployTarget({ extension, targetId, agentId })` checks the agent and that the extension is on for its project, then calls the host command registered under the target id with `{ agentId, projectId, title, branch, baseRef, worktreePath }`. Deploy targets are not plain commands (Ctrl K and `runCommand` cannot run them). A result `{ message, url }` becomes a toast with an Open link (https only). |
| `artifactTypes` | Artifacts › Open, for artifacts whose `artifact.json` has `type: "<name>:<type id>"` | The extension's entry in the same sandboxed iframe (`ExtensionArtifactView.tsx`). It receives `{ type: 'oide:artifact', artifact: { id, title, kind, type, version, content } }` on load (or when it posts `oide:ready`) and saves with `{ type: 'oide:artifact.save', content }`, a new version of that artifact only. Storage stays one of the three kinds (ADR [0009](../../adr/0009-extension-artifact-types-use-existing-storage-kinds.md)). |
| `languages` | Files editor: hover, completions, go to definition, references, symbols, Format Document, diagnostics (markers, tree colours, Problems list) | Main starts the server (`command` + `args`; optional `name`, `install`, `initializationOptions`) per (language, checkout) for trusted projects where the extension is on and declares `capabilities.spawn` (without it the languages are ignored), ADR [0019](../../adr/0019-language-servers-in-main-with-a-monaco-bridge.md). Folder and git extensions list the command line in the first-run consent. Details: [screen-files](screen-files.md#language-servers). |

The fixture `packages/extension-host/test/fixtures/ui-builtins/ext-ui` (`@oide-test/ui`) has one of
each point; `test/integration/extension-ui.test.ts`, `packages/extension-host/test/host-client-ui.test.ts`,
`renderer/src/extensions/*.test.ts(x)` and the e2e `apps/desktop/e2e/extensions.spec.ts` (Browser
preview in Focus, its default URL from Settings › Extensions, Ctrl K "Open browser preview", the
frame's opaque origin and blocked fetch) cover them.

## Developer mode (`dev-mode.ts`)

`DevModeWatcher` watches a folder the user picked (`source: 'folder'`, `devMode: true`; refused
for anything else) with `fs.watch` and calls `onReload` after a 300 ms debounce; main restarts the
host code (`client.restart(name)`) and tells the supervisor the extension's MCP servers changed
(the CLI owns those processes, so new agents pick up the change).

## Built-in extensions

| Extension | Contributes |
| --- | --- |
| `@oide/ext-git` (Git) | Commands `git.openPullRequest` (`gh pr create --web --fill`) and `git.viewPullRequest` (`gh pr view --json …`, or `--web`) for an agent's worktree; no deploy targets, no agent tools. Capabilities: spawn, network github.com. |
| `@oide/ext-browser-preview` (Browser preview) | Dependency-free stdio MCP server with one read-only tool `preview_url` (status, content type, redirect and `<title>` of a localhost URL; other hosts refused); inspector panel `browserPreview.panel` that iframes a localhost URL (posts `ready`, host answers `init` with the `browserPreview.defaultUrl` setting; no `<form>`, since the sandbox has no `allow-forms`); command `browserPreview.open` (opens the panel for the agent in Focus and navigates it). |
| `@oide/ext-languages` (Languages) | Manifest only: language servers by command name, found on PATH (then the checkout's `node_modules/.bin`), else, for TypeScript/JavaScript, CSS, HTML, JSON and YAML, the copy that ships with oIDE run with the user's Node.js ([ADR 0020](../../adr/0020-bundle-common-language-servers.md)): `typescript-language-server --stdio` (.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts), `pyright-langserver --stdio` (.py/.pyi), `rust-analyzer`, `gopls`, `clangd` (C/C++), `vscode-css-language-server` / `vscode-html-language-server` / `vscode-json-language-server --stdio` (from `vscode-langservers-extracted`, with `provideFormatter`), `yaml-language-server --stdio`, `bash-language-server start`. Each has an `install` command; when the server is missing the Files editor offers to run it in a terminal. Capabilities: spawn. |
| `@oide/ext-spannercg` (spannercg) | Off by default (`oide.defaultEnabled: false`). Project right-click menu: **Set up spannercg** (`spannercg.setupProject`; host code `dist/host.js`) starts whichever of the CLI, the database and the index is missing, and answers at once; once a project is set up, [sync, rebuild, status and remove](#spannercgs-project-menu). Trusted projects without an index are [indexed by themselves](#spannercg-indexes-projects), and indexes are [kept up to date](#spannercg-keeps-the-indexes-up-to-date). MCP server `spannercg` started as `<spannercg.path> serve --mcp --no-watch --path <main checkout>` (`${project.path}`; `"command": "${setting:spannercg.path}"`; default `spannercg` from PATH) (the user's own [SpannerCG](https://github.com/cloudspannerecosystem/spannercg) CLI or [oIDE's private copy](#the-spannercg-install), connected once with `spannercg connect` or `spannercg setup`). Declares all nine upstream tools, every one `read` because upstream marks them read-only (`spannercg_explore`, `spannercg_list_repos`, `spannercg_search`, `spannercg_callers`, `spannercg_callees`, `spannercg_impact`, `spannercg_node`, `spannercg_status`, `spannercg_files`); the server itself lists only explore (and list_repos on a shared instance) unless `SPANNERCG_MCP_TOOLS` names more. Settings `spannercg.path`, `spannercg.autoSync`, and `spannercg.cloudProject`, `spannercg.cloudInstance`, `spannercg.registryDatabase` for [Cloud Spanner](#spannercg-on-cloud-spanner). Capabilities: spawn, network spanner.googleapis.com, oauth2.googleapis.com, localhost (Spanner Omni). All agents of a project share the index of its main checkout; its `instructions` (only for a project that is `ready` or `shared`) tell them to call `spannercg_explore` before their first search or read, that it has neither their edits nor their branch's commits, and to read a file in their own folder right before they edit it. The tools return paths relative to the project, so they fit a worktree. Upstream takes the project only as an argument, no environment variable; checked by hand with a folder with a space, `&` and `%` through the npm `.cmd` shim (`e2e/spannercg-worktree-real.spec.ts`, on the person's own CLIs: `OIDE_E2E_REAL_CLAUDE`, `OIDE_E2E_REAL_SPANNERCG`). Install, Spanner Omni, sync and lifetime are decided in [ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), from [recordings](../raw/spannercg/README.md). Install, per-project setup and tools: `extensions/spannercg/README.md`. |
| `@oide/ext-themes` (Accent themes) | Manifest only: themes Blue `#7AA2F7`, Green `#7FC8A9`, Violet `#C4A7E7`, Amber `#F2C078` (tokens `accent`, `accent-contrast`). Its old `themes.nextAccent` host command changed a setting nothing read; the renderer's "Next accent colour" replaces it. |

### spannercg from off to an index

For users: `docs/site/guide/spannercg.md`. For the details of each part: `extensions/spannercg/README.md` and the sections below.

`e2e/spannercg.spec.ts` protects the whole path in the real app, through its window: turned on in Marketplace, the install, the index, the
database, an agent's MCP config, the project's menu, a sync after a changed file, the removal, and no process left after oIDE quits. A second
test declines every question and checks that no install and no download ran; a third lets publishing fail and finishes it with Retry.

- **Stand-ins:** `e2e/spannercg-stand-in.mjs` is `npm`, `docker` and `spannercg` at once, first on PATH. It prints the
  [recordings](../raw/spannercg/README.md) themselves (`docker pull`, `inspect` and the like are not recorded), and logs each call and its end. New recordings
  for a new version change what the test sees. A `hold-<step>` file makes a step wait, so that its progress can be looked at.
- **PATH** leaves out any folder with a real `spannercg`: the first question comes only without one.
- `OIDE_E2E_SHOTS=<folder>` keeps a screenshot of each step. The sync waits its real 30 seconds, so the first test takes about a minute.

### The spannercg install

`dist/install.js`, started by `onStartup`, so as soon as the extension is on ([ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), section 1).

- **Finds** a CLI that answers `--version`: `spannercg.path`, then PATH, then its own copy. The person's own is never changed;
  a path they set is never overwritten, not even a broken one. A setting that points into the extension's own folder counts as oIDE's.
- **Asks** with `ctx.ui.confirm`, by itself only once (`install.json` in `storagePath` keeps the version asked about and the
  answer). Before a yes it starts no process for the install: `node`, `npm` and `spannercg` are looked up on PATH by reading folders.
- **Installs** with `npm ci --ignore-scripts --engine-strict` from `dist/cli/` (pinned `package.json` and `package-lock.json`) in
  `<storagePath>/cli/.staging-*`, checks the version it reports, and renames it to `cli/<version>`. One folder per version:
  an update leaves the copy that running agents use, and the next start removes it.
- **Agents start** `cli/<version>/bin/spannercg` (`.cmd` on Windows), written into `spannercg.path`. It is oIDE's own launcher
  because the setting holds one program and ADR 0065 wants `node …/codegraph.js` with the update check off.
- **Failures** each get one line and Retry (`installFailure`). Without a network npm 11.6.2 prints only "Exit handler never
  called!" and no error code, so it runs with `--loglevel=http` and the reason is read from `attempt 1 failed with ENOTFOUND`.
- **Stops** npm when the extension is turned off or oIDE quits (`taskkill /t` on Windows, where npm is a grandchild).
- No new telemetry: `builtin_extension_status` already counts how it ends.

### The local Spanner Omni

`dist/omni.js`, started when the install reports a CLI that works (`onReady`), so never before it. [ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), sections 2 and 3.

- **Whose connection:** it reads the CLI's `config.json` and asks `spannercg repos --json`. Any connection but its own (the
  endpoints it gave to `setup`, in `omni.json`) is left as it is, working or not, and no Docker command runs. It changes to and from
  [Cloud Spanner](#spannercg-on-cloud-spanner) only after a question.
- **Consent** before any download; `omni.json` in `storagePath` keeps the licence version, the image and the time. Another
  `IMAGE` or `LICENCE` in the code asks again, and until the answer the container stays stopped.
- **Container** `oide-spanner-omni` (volume and network of that name too, label `dev.oide.app=spanner-omni`), on
  `127.0.0.1:15010` or a free port. `find` refuses anything with the name but not the label; start, stop and remove take the
  id it returned. The port belongs to the container, so a port taken at a restart means a new container on the same volume.
- **Only a Docker on this computer:** a `tcp:` or `ssh:` endpoint is refused, because `127.0.0.1` would be another computer's.
- **Lifetime:** `docker wait` notices the exit. `Start to shutdown due to signal` in this start's log, or exit code 0, is someone's stop
  and stays stopped; the code alone does not tell, because Docker's default stop ends in 137. Anything else is a crash, with at most three new starts (5, 20, 60 s) until the person clicks or oIDE starts again. On quit a detached `docker stop -t 120`
  outlives oIDE; a start that finds the container on its way down waits and starts it again.
- **One status, two authors:** the extension has one overall status, so this part shows its own line and adds the install's text and
  buttons under it. A failed update of the CLI stays the headline until the person uses a Spanner Omni button.
- **Images:** `omni.json` lists the images oIDE downloaded until Docker has deleted them, so an older version's does not stay behind.
- **Environment:** host processes also get `DOCKER_HOST`, `DOCKER_CONTEXT` and `DOCKER_CONFIG` (`BASE_ENV_KEYS`), or `docker` would
  talk to another Docker than the person's.
- Tests use a stand-in `docker` and `spannercg` (`src/omni-stand-in.test.helper.ts`); `e2e/spannercg-omni-real.spec.ts` does it with
  the person's own Docker, only with `OIDE_E2E_REAL_OMNI=accept`. No new telemetry: `builtin_extension_status` counts how it ends.

### spannercg on Cloud Spanner

`dist/cloud.js`; `omni.js` owns the one connection and the one status, and calls it. [ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), fifth amendment.
What a person sees and which role each error needs: `extensions/spannercg/README.md`.

- **Settings** go through `targetFrom` (Google's own formats) before a program starts; a refused or empty one answers `{ openSettings, message }`.
- **Not named, not mentioned:** `show` in `omni.js` leaves out **Connect to Cloud Spanner** while both `spannercg.cloudProject` and
  `spannercg.cloudInstance` are empty, and looks at them every 5 s to put it back, since host code is not told of a changed setting.
- **`connect`** runs `spannercg connect` with separate arguments, then `repos --json` tied to the same instance by the environment. That gives the
  exact reason of a failure (`explain`), and shows that the sign-in works where `connect` does not see one: it starts `gcloud` with
  `execFile`, which finds no `.cmd` on Windows, and it does not know an application-default sign-in alone (0.1.19,
  `raw/spannercg/cloud/`). Only then `save` writes `config.json` as `connect` would.
- **Sign-in:** a question, then `gcloud auth application-default login`, at most 10 minutes, with Cancel. Host processes also get `DISPLAY` and
  the like (`BASE_ENV_KEYS`), without which gcloud opens no browser on Linux.
- **The yes to publish** is per project id and per `cloud:<project>/<instance>/<registry>` (`createConsents`, `published.json`). `destination` in
  `projects.js` is the one place that decides where a job may write: a local database, or a Cloud Spanner with a yes and no committed `repoId`.
  Every other run gets an empty `SPANNERCG_REGISTRY_REPO_ID`. `cloudEnv` ties the run to the instance and sets `SPANNERCG_STORE_SOURCE=0`.
- **Read:** `publishedByOthers` looks for the ids of `sharedIds` (the git remote without user name, scheme and port, and the folder inside the repo) in
  `repos --json`, which gives only names. Those ids are the same on every computer, so two people do not publish one repo twice.
- **Whose graph:** because a teammate's oIDE gives the same id, `begun` in the yes says that a graph under it is oIDE's. It is set right before
  `index` and cleared as soon as a newly read list lacks the id: after a run that failed or was cancelled, at a start, and before a sync. A graph that
  appears without it is a teammate's (`isTheirs` in `projects.js`): the yes and an unfinished `.spannercg/` go, and the project is `shared`.
- **Nothing is deleted there.** `index` refuses a graph that exists; under an id that oIDE began to publish (`begun`) that counts as done, and a sync
  brings it up to date. A graph that someone deleted is `elsewhere`, not published again by itself. Removing the index withdraws the yes.
- **Each cloud sync reads `repos` first**, because a real `sync` ends with an error, not a warning, when it finds no sign-in. Then only the local index is synced.
- **Changing over:** `connectCloud` and `use` ask with both names; `leaveAlone` stops oIDE's container (`stopUnused`); `theirs` in `omni.json`
  remembers the person's own Spanner Omni for the way back. `setMissing` puts the names of projects that the database lacks in the status.
- **Secrets:** [security](security.md#google-sign-in-for-spannercg). No new telemetry: `builtin_extension_status` counts how it ends, and
  nothing about the instance or project may be sent.
- Tests: `src/cloud.test.ts`, with a stand-in `spannercg`, `gcloud` and Google (`src/cloud-stand-in.test.helper.ts`), through the real `activate`.

### spannercg indexes projects

`dist/projects.js`. `omni.js` tells it what there is to index into (`onDatabase`): `none`, `local` (oIDE's Spanner Omni, or the
person's own on a loopback address), `shared` (anything else, with `cloud` when it is a Cloud Spanner), or undefined while that is not settled or the
database is down. [ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), section 6 and its second amendment.

- **One queue** (`createQueue`) for every spannercg job in a project: one job at a time, never two for the same project. Syncs go
  through it too, and later rebuild and remove jobs. Jobs get an `AbortSignal`; cancelling a waiting job only takes it out.
- **By itself** only with `none` or `local`, for trusted projects from `ctx.projects` (so always the main checkout). With
  `shared`, unless the person [published the project](#spannercg-on-cloud-spanner), it runs only when the person asks, with an **empty** `SPANNERCG_REGISTRY_REPO_ID`: spannercg then keeps the index local even
  when `spannercg.json` names a repo (tried with 0.1.19).
- **Never the wrong database:** the person can run `spannercg connect` at any time. Before a job that publishes, `omni.isConnected`
  compares `config.json` with the database the job was meant for; when it differs the job ends and the connection is looked at anew.
  `index`, `drop-repo` and `repos` also get `SPANNERCG_SPANNER_BACKEND` and `SPANNERCG_SPANNER_ENDPOINT` (`targetEnv`), which win over
  `config.json` (tried with 0.1.19), so a change during the job does not matter either.
- **Repo id** `<name, 16 characters>-<10 hex digits of the project id's hash>`. spannercg names the database after the first 27
  characters, so a longer id could share one with another project.
- **Finished or not:** `projects.json` in `storagePath` gets an entry by folder before `index` starts and its time after it ends, so an
  index that was cut short is done again. Exit code 0 is not enough: `.spannercg/` has to be there and the id in `repos --json`. The
  id is remembered only then; a list that cannot be read is a failure with Retry.
- **`index --no-local-state`** when the local index is finished and only the publishing is left. It does not touch
  `.spannercg/`, which Windows would refuse while an agent's server is open.
- **Ending a job** ends the whole tree: `taskkill /t` on Windows, a process group elsewhere (`run.js`, for every program the
  extension starts).
- **Status** per project; its buttons are the commands `spannercg.indexProject` and `spannercg.cancelIndex`. No new telemetry:
  `builtin_extension_status` with scope `project` counts how it ends.
- Tests use a stand-in CLI (`src/projects.test.ts`). `e2e/spannercg-worktree-real.spec.ts` goes from turning the extension on to an
  agent's `spannercg_explore` with the person's own CLIs, only when asked.

### spannercg's project menu

`dist/menu.js` has the handlers and dialogs, `dist/projects.js` the state and the jobs. The items per state are in
`extensions/spannercg/README.md`; `manifest.test.ts` checks them.

- **State:** `menuState` derives `none`, `busy`, `ready`, `failed` or `shared` from the queue and what `look` finds, and `check()` sets it at every
  look: at the start, and when a job is queued or ends. Nothing about it is stored by the extension. A local index means `ready`, whatever failed since.
  `shared` needs the graph to be in the connected database's list (`Look.reads`); a `repoId` that nothing here can read is `none`.
- **Errors:** a failed rebuild or removal is kept in `troubles`, not in `failed`, so the project's status goes on. The newest error is the
  headline; once a sync works it is the "Last error" line. The sync that makes up for a failed rebuild waits 30 s, so that the error is seen.
- **Rebuild and remove** are jobs in the same queue, before the others that wait. What the dialog named is the job's `Plan`; `asPlanned`
  compares it with what is there when the job starts, and `omni.isConnected` looks at `config.json` once more.
- **Only its own graph:** `planOf` gives a graph to drop only when `projects.json` says that oIDE published it for this project (or the id is
  `repoIdFor`), and no other project has that id. `spannercg.json` comes from the repo and can name anything. An id with other characters than
  `REPO_ID` is refused, and `programCommand` passes no argument to a `.cmd` shim that cmd.exe could read.
- **`stopDaemon`** ends upstream's background process of that project, which keeps the index open, once it has answered with its process id.
- **After a removal** `projects.json` keeps `removed: true` for the folder. An index made in a terminal later counts again.
- **Cut short:** `partial: true` stays until a sync or a rebuild works.
- **A cancelled sync** is `held` in `sync.js` until the next change or Sync now, and its failures are forgotten, or no change would plan one.
- Telemetry: nothing new; `extension_project_command_run` and `builtin_extension_status` count them.
- Tests: `src/host.test.ts`, and `src/daemon.test.ts` for `stopDaemon` (an old note, another process id, another project). By hand, in the real app with the person's own spannercg: `e2e/spannercg-menu-real.spec.ts`. It puts a stand-in
  `docker` first on PATH, because it answers every dialog with yes, Spanner Omni's licence too.

### spannercg keeps the indexes up to date

`dist/sync.js` (`createSchedule`) decides when a project is due, `syncJob` in `dist/projects.js` runs `spannercg sync` in the same queue.
[ADR 0065](../../adr/0065-oide-sets-up-and-runs-spannercg.md), third amendment.

- **One mechanism:** agents' servers start with `--no-watch`, so only oIDE's sync updates an index. A running server sees the result.
- **Due** 30 s after the last `ctx.projects.onFilesChanged`, at most 5 min after the first change; once after a start; and when the
  database is back. A change during a sync makes the project due again; `check()` queues it once the job has ended, so one more, not one each.
- **No loop:** `matters` drops changes that touch only `.spannercg/` (at any depth) or the root's `spannercg.json`.
- **Pulls and landed branches** need nothing of their own: they change files in the main checkout. `extensions.test.ts` checks it with
  the real watcher and git, and that the same commit in the agent's worktree sends nothing.
- **Which:** trusted projects with a finished `.spannercg/`, also one that oIDE did not make. It publishes only to a database on this
  computer that has the project already, or a Cloud Spanner that oIDE published it to; else `SPANNERCG_REGISTRY_REPO_ID` is empty and the sync stays local.
- **No index yet:** a project that is due without one is not due any more (`idle`), so that a change after the person ran `spannercg index`
  plans a sync again.
- **Database down:** the local index is synced with the CLI alone, and `into` remembers that the database lacks it. The person's own
  Spanner Omni on a loopback address, down when oIDE looked, is noticed by `lookAgain` in `omni.js`: a connect to its port every 30 s, and
  only when that answers the CLI is asked (less often while it answers and still does not work). A sync that says
  "Could not update the remote codebase knowledge" (exit code 0) counts the same when it could not connect.
- **Copy refused** by a database on this computer for another reason: `refused` in `sync.js`, with the waits of a database that is down. The local
  index is right, so the status stays `ok`, with the reason and **Retry**. For "exceeds the maximum size limit" the button is **Rebuild index…**: 0.1.19 never
  clears `push_dirty_deleted` in `project_metadata` and copies it along, so from 2,621,440 characters on every copy fails until `index` makes the file
  anew. Cloud Spanner refusing a sync is still an error.
- **Failures** wait 1, 5, then 30 min each; file changes do not shorten that, also not one that became due while the failing sync ran. Tries by itself do not show "Syncing…", because each new
  turn to `error` would be a new toast. Retry is the command `spannercg.syncProject`.
- **`spannercg.autoSync`** is read at every look, since host code is not told of a changed setting; turned on again, the next change syncs.
- `projects.json` keeps the time of the last sync (`syncedAt`). Telemetry: `builtin_extension_status` leaves out routine syncs.
- Tests: `src/sync.test.ts` moves oIDE's clock by hand and runs the stand-in CLI. `e2e/spannercg-worktree-real.spec.ts` renames a function in
  the main checkout and lets a new agent find it, with the person's own CLIs, only when asked.

The built-ins' bundled code lives in `dist/` (plain ESM, checked with `checkJs`); `extensions/.gitignore`
re-includes `dist/` and `.gitattributes` pins LF so packed hashes match across OSes.

## Gaps

- spannercg's answers call themselves identical to a Read and say not to read a shown file again, also in a worktree where the
  file differs, and in the main checkout until the next sync. oIDE can only contradict that in the server's `instructions`; upstream has no option for it (0.1.19).
- Declared `capabilities` are shown for consent, not enforced (open question 12, SEC-14): see Host
  process limits above. Revisit when Electron's utilityProcess supports Node's permission model.
- Language servers (ADR 0019): no rename, code actions, semantic tokens, inlay hints or workspace
  symbols yet. Typed artifacts cannot be created from the UI yet (ADR 0009).
- UI loads for extensions that are on globally or in some project; one that only a team file
  (`.oide/extensions.json`) turns on gets its agent tools but no host code or panels, as before.
- The proxy speaks Streamable HTTP; legacy SSE remotes behind OAuth are not proxied.
