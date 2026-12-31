# Desktop shell

The Electron app in `apps/desktop` (electron-vite): a hardened main process, a preload that exposes
exactly `window.oide`, and a React 19 + Tailwind v4 + Zustand renderer that draws the Mission
Control frame. Domain services (agents, git, store, extensions) plug into two seams in main; screens
plug into a registry in the renderer. Contract: [protocol](protocol.md). Look: [design-system](design-system.md).
Packaging: [packaging](packaging.md). Process model: [architecture](architecture.md).

## Layout

```
apps/desktop/
  electron.vite.config.ts      main (ESM, bundles @oide/*), preload (CJS, sandbox), renderer (React, Tailwind, CSP meta)
  vite.web.config.ts           renderer-only dev server with the mock bridge (pnpm --filter @oide/desktop dev:web)
  electron-builder.yml         installers, fuses, publish config (see packaging.md)
  playwright.config.ts, e2e/   Playwright for Electron smoke tests
  src/main/
    index.ts                   app start, single-instance lock, windows, quit hooks
    windows.ts                 WindowRegistry (active = focused last), cascadePosition (see windows.md)
    warnings.ts                imported first; silences only the node:sqlite ExperimentalWarning
    window-state.ts            remembers bounds (userData/window-state.json), min 1100×700
    context.ts                 MainContext passed to services and handlers
    ipc/router.ts              IpcRouter, IpcError, attachRouter
    ipc/emit.ts                createEmitter (validated events), FrameBatcher, createAgentEventBatcher
    security/                  csp.ts, hardening.ts, external.ts (URL allow-list), paths.ts, roots.ts
    services/index.ts          createServices(ctx)  ← seam
    services/terminals.ts      TerminalService (@lydell/node-pty)
    handlers/index.ts          registerAllHandlers(router, services, ctx)  ← seam
    handlers/{app,shell,dialog,terminal}.ts
  src/preload/index.ts         contextBridge → window.oide
  src/renderer/
    index.html                 CSP meta injected at build (%OIDE_CSP%)
    src/main.tsx, App.tsx      fonts, keymap attach, mock bridge in dev browser, store boot
    src/components/frame/      AppFrame, Header, HeaderSlot, Rail, StatusBar, CommandBar, Toasts, OrchestratorButton; on a phone PhoneNav, StatusSheet, BottomLines (phone.md)
    src/components/orchestrator/  the orchestrator's panel and its transcript model
    src/components/ResizableAside.tsx  resizable sidebars (drag / keyboard, widths in settings.ui.panelWidths); sheets on a phone
    src/lib/{useSheet,backStep}.ts  a sheet's focus and keys; the browser's Back closes what is open (phone.md)
    src/screens/<Name>/        one folder per screen; registry.tsx lists them
    src/stores/                router, agents, projects, scope, settings, cli, ui
    src/lib/                   bridge, keymap, useKeymap, commands, coreCommands, boot, format, panels, mock/
```

## Main process

- **Windows**: any number of `BrowserWindow`s on one profile ([windows](windows.md), ADR 0019), each with `contextIsolation`, `sandbox`, `nodeIntegration: false`,
  `webSecurity`, no webview tag; `app.enableSandbox()`; dark `#0E1013` background; bounds restored.
  The `oide-artifact:` scheme is registered as privileged before ready (artifact previews).
  `OIDE_USER_DATA` overrides userData (tests); otherwise unpackaged runs (`pnpm dev`) use their own
  profile, `<appData>/oIDE Dev` (`profile.ts`, [ADR 0029](../../adr/0029-dev-runs-own-profile.md)), so a
  dev build runs beside the installed app instead of handing off to it. The single-instance lock is
  per userData folder, and a second start on the same profile opens another window in the running process. Events go to every
  window (`ctx.emit`); `ctx.emitActive` and `ctx.getWindow()` mean the window focused last.
  `ctx.hasWindow()` says whether any is open; in [web mode](web-mode.md) it means a connected browser tab.
- **Hardening** (`security/hardening.ts`, applied to every webContents): navigation away from the app
  and `window.open` are refused; allow-listed `https` URLs (`security/external.ts`, extend with
  `allowExternalHost(host)`) open in the system browser; `<webview>` refused; permissions denied except `clipboard-sanitized-write` (every frame) and `clipboard-read` for the app's own top-level page only (`security/permissions.ts`; the editor's right-click Paste reads through `navigator.clipboard`; artifact previews and extension panels are iframes and are refused).
- **Edit menu** (`edit-context-menu.ts`, attached in `index.ts` `openWindow`): Electron shows no context
  menu by default, so main builds one from the `context-menu` event's `ContextMenuParams`
  (`editMenuTemplate`, pure and unit-tested): spelling suggestions and Add to dictionary for a
  misspelled word (only if spellcheck is on; windows start with `spellcheck: false`), Cut / Copy / Paste /
  Select all (Electron `role`s, enabled from `editFlags`; Cut and Copy off with no selection) in an editable
  field, Copy for selected read-only text (transcript), and Open link / Copy link address on a link. Open
  link follows `shell.openLink`'s rule (`security/open-link.ts`; see [security](security.md)); a link to the
  app's own URL (a relative href) is dropped. No items, no menu. Only the app's own top-level page gets it:
  never a subframe (artifact and extension iframes) or a non-app page. Surfaces with their own menu
  (Monaco, terminals, the Files tree, the Wall project row) call `preventDefault`, so Chromium sends main
  no event and they keep only their own menu. No telemetry event (bare edit actions answer no product question).
- **CSP** (`security/csp.ts`): `script-src 'self'` (no inline, no eval), styles allow inline (Monaco,
  xterm), fonts/images allow `data:`/`blob:`, workers allow `blob:`, `frame-src` = `APP_FRAME_SRC`
  (`oide-artifact:`, the sandboxed artifact previews; see [security](security.md)). Injected as a
  `<meta>` at build and as a header for the dev server. Dev adds `'unsafe-inline'` scripts and the
  HMR socket only.
- **Quit**: `ctx.onQuit(fn, name?)` hooks run on `will-quit` one after another in registration order,
  each capped (7 s, 12 s total; `reliability/shutdown.ts`), then logs are flushed and `app.exit(0)`.
  Use it to deny pending permissions, stop agents, close the database. `before-quit` stops crash
  reloads. Crash isolation, logs, crash reports and diagnostics: [reliability](reliability.md).

### IPC router

`IpcRouter` sits on `IPC_INVOKE_CHANNEL`. A request is `{ command, input }`:

1. Unknown command, or no registered handler → `{ ok: false, error: { code: 'not_implemented' } }`.
2. `Commands[command].input.safeParse(input)` → `invalid_input` on failure. Handlers get parsed
   data (defaults applied).
3. Handler result is checked against `Commands[command].output` → `invalid_output` on drift.
4. Throw `new IpcError(message, code)` (or any error with a string `code`, like
   `PathOutsideRootError` → `forbidden_path`) to choose the code; anything else is `internal`.

Senders other than the app's own page get `forbidden`. Events: `ctx.emit(event, payload)` validates
against `Events` and sends `{ event, payload }` on `IPC_EVENT_CHANNEL`. Agent events go through
`ctx.agentEvents.push(ev)`, which flushes one `agents.batch` per ~16 ms (max 2000 per batch).

### Seams for domain services

```ts
// src/main/services/index.ts
export interface Services { terminals: TerminalService /* add yours */ }
export async function createServices(ctx: MainContext): Promise<Services>

// src/main/handlers/index.ts
export function registerAllHandlers(router: IpcRouter, services: Services, ctx: MainContext): void
```

To add a domain: construct the service in `createServices` (register folders with
`ctx.roots.add(path, 'project' | 'worktree' | 'artifact')`, cleanup with `ctx.onQuit`), write
`handlers/<domain>.ts` exporting `register<Domain>Handlers(router, services, ctx)` that calls
`router.register('<command>', handler)`, and call it from `registerAllHandlers`.

**Paths from the renderer** must go through `ctx.roots.assertAllowed(path, kinds?)` (or
`assertInside(root, candidate)` from `security/paths.ts`), which resolves `..` and symlinks (longest
existing prefix, so new files work) and compares case-insensitively on win32/darwin. Use the
returned real path for the actual file operation.

Every command in the contract has a handler (see "Services and handlers" below);
`shell.openExternal` (https + allow-list) and `shell.revealPath` (allowed roots only) are the
Electron-only ones, in `handlers/shell.ts`. `TerminalService` coalesces pty output per ~8 ms into `terminal.data` and emits
`terminal.exit`. On Windows it replaces node-pty's console-process lookup on each pty
(`guardWindowsPtyKill`): node-pty `child_process.fork()`s a helper for it on kill, which throws in the
packaged app (the `runAsNode` fuse is off) as an unhandled rejection; instead the shell's process tree
is killed with `taskkill /T /F` before node-pty closes the pseudo console. It is also the place for the sign-in terminal (`create({ cwd, command: 'claude' })`),
which the renderer's sign-in dialog (`components/terminal/SignInDialog.tsx`, `useTerminals` group
`signin`) starts and draws like any other terminal.

### Services and handlers (main-process wiring)

The domain layer runs in plain Node so `test/integration` can drive it without Electron:

```
services/index.ts             createServices(ctx): TerminalService + electronPlatform(ctx) → createCoreServices, artifact protocol, onQuit(dispose)
services/platform.ts          Platform: cipher (safeStorage), pickFolder/pickFile, confirmTrust, notify, openExternal,
                              forkHost + hostEntry, forkWatcher (out/main/watch-worker.js), forkPdf (out/main/pdf-worker.js), builtinExtensionDirs, bundledIndexPath, cliPathOverride, terminals, background
services/electron-platform.ts the Electron Platform; registerArtifactScheme / handleArtifactScheme (oide-artifact://)
services/core.ts              createCoreServices(opts) → Services; resolveArtifactUrl, ARTIFACT_CSP
services/projects.ts          ProjectsService: open (picker, must be a git repo → top level, trust dialog on first open), trust, remove, roots
services/agents.ts            AgentsService: Supervisor + ports (WorktreeProvider, EventSink, SettingsProvider, SecretProvider),
                              notifications, EditTracker (files being edited), restore/resume, shutdown
services/git.ts               GitService: sync/fetch/pull/push/commit/log, worktree cards + PR (gh), overlaps, diff, mergeLocal + cleanup,
                              openPr, pruneOrphans, a watch per checkout (main/watcher/), debounced tile diffs, periodic fetch
services/extensions.ts        ExtensionsService: registry, installer, CustomTools, McpProxy, ExtensionHostClient, dev mode, agentConfig()
services/cli.ts               CliService: detectCli (OIDE_CLAUDE_PATH > Settings CLI path > PATH > installer folders), signedIn learned from agents
shell-path.ts                 resolveShellPath: the login shell's PATH for an app opened from the Dock/Finder (see Lifecycle)
handlers/domain.ts            registerDomainHandlers (no Electron imports); handlers/index.ts adds shell.ts
```

`Services` = `{ platform, terminals, store, secrets, worktrees, artifacts, mcp, cli, projects, agents, git,
extensions, picked, notices, flushNotices(), dispose() }`.

**Ports implemented for the supervisor** (`services/agents.ts`):

- WorktreeProvider: `worktree-from-main` / `-from-current` (or `spec.baseRef`, used by reconcile) →
  `WorktreeManager.create` at Settings > Agents > Worktree location, root registered; `project-folder`
  → the main checkout with `baseRef` = HEAD sha and no branch (refused for Bypass). `runSetup` runs
  `.oide/setup` (from `forProject`) **only for trusted projects** and never in the project folder,
  streaming lines to the tile. `remove` = `worktree remove --force` + branch delete.
- EventSink: inserts the `agents` row on first sight (events have a foreign key), stores events
  (raw JSON parsed), usage samples, subagents; pushes every event (partials too) to `ctx.agentEvents`;
  learns `signedIn` (init → yes, auth error → no); records Edit/Write/MultiEdit/NotebookEdit paths;
  schedules a diff refresh after tool results, reviews and results.
- SettingsProvider: global settings, `cli()`, techniques and rules from `SettingsService.forProject`
  with trust, extension tools / extra MCP servers / extra env from `ExtensionsService.agentConfig`
  (`resolveAgentMcpConfig`; `spec.extensions` narrows, empty = all enabled for the project, or none with `spec.extensionsOnly`),
  `addAllowRule` → `.oide/permissions.json`, a sync `resolveArtifact`.
- SecretProvider: `model:<id>` from the secret store. Broker: `OideMcpServer` with an adapter from
  `ArtifactStore` to its ctx-based `ArtifactsBackend`.

**Handlers** (one file per domain): `projects.ts` (projects.*, scope.*, cli.*), `agents.ts`, `git.ts`
(git.*, review.*), `files.ts`, `settings.ts` (settings.*, usage.summary), `extensions.ts`
(extensions.*, custom.*), `artifacts.ts`, `dialog.ts`, `terminal.ts`, `app.ts`, `shell.ts`.
Behaviour worth knowing:

- `projects.open({ path? })`: no path → native picker (null on cancel); not a repo → `not_a_repo`;
  a subfolder opens its repo's top level; first open asks trust natively (default "Not now").
  `projects.initFolder`, `projects.create`, `projects.clone` / `cancelClone` and
  `projects.githubRepos` back the New project dialog: see [new-project](new-project.md).
- `agents.answerPermission`: wrong or stale id → `not_found`. Bypass refusals → `forbidden`; a second
  project-folder agent → `conflict`. A lead slot `custom:<id>` maps to `spec.customModel`.
- `review.sendFeedback`: unsent comments → one `review-feedback` message with `path:line` refs,
  delivered first, then marked sent; nothing to send → `invalid_input`.
- `git.mergeLocal`: then cleanup per Settings (`right-away` archives the agent before Merge answers and
  removes worktree + branch after, in the background: deleting a worktree's `node_modules` took seconds to
  minutes on Windows and Merge looked stuck; `after-7-days` is swept at startup, `never`). Both keep a
  `merged:<id>` record until the worktree is gone, so a delete that a quit or an error interrupted (or a
  sweep whose removal throws, say on a file Windows holds open) is tried again on the next start. The
  startup sweep runs in the background (never holds up the start); for "Right away" it only touches agents
  still archived. While a merged worktree is being deleted, `agents.unarchive` refuses (`conflict`); the
  row written after the delete is re-read, so a rename made meanwhile is kept. `git.reconcile`
  spawns one agent from the first branch with both branches and the overlapping files in its goal;
  both agents must belong to the given project and be different, on different branches
  (`invalid_input` / `conflict` otherwise). Source control's PR lookups are cached per project and
  branch, so two projects with the same `oide/<slug>` branch never see each other's PR, and a fetch
  clears only that project's entries.
- `files.*` take `root` (project or worktree path) + a relative path; `.git` is hidden/refused.
  `files.editingAgents({ path })` (absolute) → agents editing the same project-relative file while
  they are starting/running/needs-permission. `files.mentionedIn` scans artifact contents.
- `artifacts.previewUrl` → `oide-artifact://<id>/<entry>`; `artifacts.allowHost({ id, host, scope: once | always })` and
  `artifacts.forgetOnceHosts({ id })` answer a preview's "Allow this site?" bar ([ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)); `artifacts.import({ filePath })` and
  `extensions.addFromFolder({ path })` need a path the user picked with `dialog.pickFile` /
  `dialog.pickFolder` in this session (`forbidden_path` otherwise).
- Message attachments: `dialog.pickFiles` (multi-select) and preload's `attachDropped` (the preload-only
  `IPC_DROP_CHANNEL`, paths read with `webUtils.getPathForFile` from real dropped `File`s) register paths as
  picked; `agents.send` / `agents.spawn` accept file attachments only from those or from inside the agent's
  worktree. Details: [screen-focus](screen-focus.md#attachments).
- `settings.saveCustomModel({ apiKey })` stores the key in the secret store; `settings.get` reports
  `hasKey` only. `settings.testCustomModel` refuses Anthropic hosts.
- `cli.openSignIn { cols?, rows? }` opens a terminal (in userData) running the detected `claude`;
  only the sign-in dialog's xterm calls it, so the pty always has a view.

**Events**: `agents.summary` / `agents.removed` / `agents.batch` (supervisor + sink), `projects.changed`,
`git.changed { projectId }` (watchers,
~1 s debounce; tile diff refresh, where only the latest refresh started per agent may write, so a
slow older `git diff` never restores stale counts, and committing an agent's pending work (Merge, Open PR)
recounts at once (`settleDiff`) so a refresh torn by that commit is never archived; background fetch of trusted projects with a remote 15 s after launch,
every Settings > Agents > fetch interval, and on window focus when the last round is 3+ minutes old
(none when the interval is 0 or the machine is offline; one round at a time); after
commit/pull/push/merge/PR), `settings.changed`, `cli.changed`, `extensions.changed`,
`extensions.hostState`, `artifacts.changed { id? }` (store changes and MCP artifact use), `notify`
(plus a native `Notification` per Settings > Agents > Notifications for needs-permission,
has-question, ready-for-review and error, and for turn-ended ("<title> ended its turn", with its last message) under the
ready-for-review switch; `waiting-on-job` notifies nothing, and the `turn-ended` after it only when the agent is not
woken within 5 seconds; an agent that waits for the Vault is told [in another way](vault.md#telling-the-person); clicking it focuses the window; none while Do not disturb is on,
`agents.notifications.snoozedUntil` in the future, set from the status bar bell; in-app toasts still show).
A turn that ends on an action Auto mode blocked (`AgentSummary.autoBlocked`, `waitsAfterAutoBlock` in `@oide/protocol`)
is told like a permission prompt, in place of "ready for review", "has a question" or "ended its turn": a warning toast "<title> stopped:
Auto mode blocked <what>" (`autoBlockedText`; "(and N more)" past one) with `kind: 'needs-permission'`, so its Open (and
the desktop notification "<title> stopped") goes through `showAgentFromNotification` and an artifact agent opens in its
Agent panel. Same Needs permission setting and Do not disturb rules. Told once per block (`autoBlockTold`, by the last
block's tool call id): a later turn that blocked nothing new (an oIDE notice) is not told again, nor an agent restored at
start.
**App icon badge** (`Platform.setAttention`, Settings › Agents › App icon badge, on by default): the number of
Wall agents that need permission or have a question (or whose turn Auto mode stopped, until the person writes or
changes the mode, or whose turn is over while they wait for the [Vault](vault.md)), on the dock (macOS) / launcher (Linux, Unity) icon; on
Windows the taskbar button flashes when one starts to need you while the window is in the background (not during
Do not disturb). Redrawn at restore and on every status change, archive, removal and settings change. Narrower
than the Wall's Needs you chip on purpose (no error / rate-limited): it counts agents you can unblock now. Notices raised during startup (secure
storage unavailable, orphaned worktrees, settings load errors) are sent as `notify` after the page loads.

**Shell PATH** (`shell-path.ts`, [ADR 0028](../../adr/0028-login-shell-path.md)): macOS starts an
app opened from the Dock, Finder or Spotlight with launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
and Linux launchers miss what `~/.bashrc` adds. So `claude` (`~/.local/bin`), `gh` and `pnpm`
(`/opt/homebrew/bin`) and `node` (nvm) looked missing to oIDE, its agents, extension MCP servers and
language servers, while a terminal found them.

In packaged macOS and Linux builds, `start()` creates a `StartupShellPath`, which asks the user's
login shell while Electron gets ready:
- The shell runs `$SHELL -l -i -c` (csh/tcsh: `-ic` with `argv[0]` `-tcsh`, their other way to log
  in) with `printenv PATH` between random markers. The probe uses `command \printenv` (and the
  shell's equivalents), so aliases and functions in the startup files cannot answer instead.
- It runs detached, from the home folder, with stdin closed and `OIDE_RESOLVING_ENVIRONMENT=1`
  (startup files can skip slow work).
- It has a 5 s timeout, after which its process group is killed. After the shell exits, oIDE waits
  only 250 ms for the rest of its output, even if a background job holds stdout open.
- Only PATH is read. When the shell's PATH has folders the inherited one lacks, `process.env.PATH`
  becomes the shell's PATH followed by the inherited entries it lacks (relative and empty entries
  dropped, SEC-01). Otherwise PATH stays as inherited.

`apply()` runs before `createServices`, so restored agents start with the result. Every answer is
saved in userData (`shell-path.json`, keyed by the shell) for the next start:
- Without a saved answer (the first start), `apply()` waits for the shell, at most 5 s.
- With one, it waits at most 1.5 s from the shell's start (`SAVED_WAIT_MS`), which most shells need
  less than, then uses the saved PATH. It also uses the saved PATH when the shell fails or times out.
  A later fresh answer replaces it for the rest of the session; `start()` then runs `cli.detect`
  again if the CLI was not found. Programs resolved during startup (restored agents, `gh`, the Node
  for the secrets launcher) keep what the saved PATH gave them until the next start.

The outcome (`added`, `unchanged`, `timeout`, `failed`, `skipped`) is logged, shown in Settings ›
Diagnostics (Shell PATH, with "saved at the last start" while that one is in use), and sent in
`app_started` (`shell_path`, with `shell_path_saved` when startup used the saved PATH). `OIDE_SHELL_PATH=1`/`0` forces it on or off; dev and e2e skip it, since they start
from a terminal or a harness.

`detectCli` also tries the installers' folders after PATH (`knownCliPaths`): `~/.local/bin`,
`~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`, and `%USERPROFILE%\.local\bin\claude.exe` on
Windows, whose native installer does not edit PATH. So the CLI is found even when the shell does not
answer.

**Lifecycle**: startup = login shell PATH (above), migrations (`openStore`, backup first), MCP server, projects + roots, per
project `worktree prune` + orphan listing, `events.compactOlderThan(30)`, usage samples older than
90 days dropped, artifact rescan, extensions (registry load, proxy, host `onStartup`),
`agents.restore()` (agents working at quit, recorded in `ui_state` key `agents:resume-on-start`, or
left live by a crash, are resumed with `--resume`), merged-worktree sweep, CLI detection. Quit =
MCP server closed (pending prompts denied), agents stopped (sessions resumable), watchers,
extension host, proxy, database.

## Preload

Exposes exactly `{ invoke, on, platform }` as `window.oide` (`OideBridge`). It refuses command and
event names outside the contract. Errors reject as `Error("[code] message")` because contextBridge
only carries the message; read the code with `ipcErrorCode(err)` in the renderer. Built as a single
CommonJS file (`out/preload/index.cjs`), as sandboxed preloads require.

## Renderer

### Talking to main

```ts
import { oide, invokeOr, ipcErrorCode, isNotImplemented } from '../../lib/bridge';
const list = await oide.invoke('agents.list', undefined);
const off = oide.on('agents.summary', (s) => …);
const maybe = await invokeOr('git.worktrees', { projectId }, []); // [] while main has no handler
```

`oide` forwards to `window.oide`. Only in a dev build without a preload (a plain browser on
`pnpm --filter @oide/desktop dev:web`, port 5174) does `main.tsx` install the **mock bridge** from
`src/lib/mock/` (dynamic import, absent from production bundles). Fixtures mirror the canvas:
projects oide / billing-api / docs-site, the six agents with their statuses, subagents, activity,
the "npm install node-pty" permission prompt (`requestId: 'perm-1'`), the Focus transcript events,
a review submission with checks, diffs, artifacts, usage and CLI info. Every fixture is parsed
through the protocol schemas. Extend `fixtures.ts` and the `handlers` map in `mockBridge.ts`; unknown
commands reject with `[not_implemented]` exactly like main.

### Stores (Zustand, `src/stores/`)

| Store | State | Actions / helpers |
| --- | --- | --- |
| `useRouter` | `route: { screen, params }`, `back`, `forward` | `navigate(screen, params)`, `replace`, `goBack`, `goForward`; an open artifact (`artifacts` with `open`) gets its grid as the step before (`historyStepsFor`), `closeArtifactViewer` ([screen-artifacts](screen-artifacts.md)) |
| `useAgents` | `byId`, `order`, `events[agentId]` (live tail ≤ 2000), `loaded` | `load`, `applySummary`, `applyBatch`, `remove`, `prependHistory`; hooks `useAgent`, `useAgentEvents`, `useAgentsInScope(scope)`, `useAgentCounts`, `useAgentHistory(agentId)`; pure `agentsInScope`, `countAgents`, `nextNeedsYou`, `nextNeedOfKind` (Focus's N), `stepAgent`, `isNeedsYou`; `loadOlderEvents` |
| `useProjects` | `list`, `loaded` | `load`, `open(path?)`, `remove`; `projectName(list, id)` |
| `useScope` | `scope` (`'all'` or project id) | `load`, `setScope` (saves via `scope.set`; per window, not broadcast; back to `all` when the project is removed) |
| `useSettings` | `settings` (null until loaded) | `load`, `update(patch)`; `useSetting(select, fallback)`; applies the accent colour |
| `useCli` | `info`, `detected`, `checking`, `usage` | `detect`, `refreshUsage` (on agent/project events, see below); `cliHealth(info, detected, checking)` |
| `useUi` | `toasts`, `commandBar`, `headerSlots` | `pushToast` / `toast(msg, level)`, `dismissToast`, `holdToast` / `releaseToast`, `retireStaleToasts(byId)`, `openCommandBar(mode?)`, `closeCommandBar` |

`lib/boot.ts` subscribes every store to its events (`agents.*`, `projects.changed`,
`settings.changed`, `cli.changed`, `notify` → toasts, `extensions.changed`, `command.invoke`) and
loads initial state; `not_implemented` answers resolve to empty state without console noise.
`connectUsage` refreshes `usage.summary` (debounced 2 s) on `agents.summary`, `agents.removed` and
`projects.changed`, and once after local midnight (tokens today roll over without an event); there is no
fixed-interval polling. `connectKeybindings` (`lib/keybindings.ts`) loads keyboard rebinds from Settings.

**Toasts** (`components/frame/Toasts.tsx`, `stores/ui.ts`): dark raised cards (`bg-raised`, radius 10) with a
status icon and matching border per level (info accent, success green, warning amber, error red; [ADR 0022](../../adr/0022-dark-toasts.md)),
kit buttons and a close icon button (`Dismiss: <message>`). Bottom-left, right of the rail and 12px above the
status bar, so they never cover a screen's action column (the line's answer cards, and on a phone Focus's message box and the Artifacts selection bar, lift them with `--toast-lift`). Info and success leave after 5 s, warnings after
10 s, errors stay until dismissed (`TOAST_DURATION`); hover or focus holds one. They lie under an open dialog, except one with `overDialog` (a project added from Spawn), not on a phone. A repeat of the same toast
(same `key`, or level + agent + message) refreshes it and shows ×N. At most 3 (`MAX_TOASTS`); the oldest
non-error goes first. `notify` carries an optional `kind` (`needs-permission`, `ready-for-review`,
`agent-error`, `has-question`, `turn-ended`) and `requestId`: one toast per agent and kind, and `retireStaleToasts` (subscribed to the
agents store) removes a needs-permission toast as soon as that prompt resolves, and a ready-for-review,
has-question or turn-ended toast when the agent works again. Needs-permission, has-question and turn-ended toasts are not shown for the
agent already on screen (its Focus, or its tile when Agents shows the tiles; a row on the Line does not show the request). On a phone they take the full width above the
bottom bar, in one column with the connection banner and the voice lines ([phone](phone.md#the-frame)). The region is `aria-live="polite"`; errors are `role="alert"`.

### Screens and the frame

`AppFrame` = 44px `Header`, 56px `Rail`, the screen, 26px `StatusBar`, plus `CommandBar`; `App` adds `Toasts` with the other
lines at the bottom (`BottomLines`). In a window under 700 px a bar at the bottom takes the place of the rail and the status bar, whose parts are in
More › Status ([phone](phone.md#the-frame)).
The rail's top group is `RAIL_TOP` in `screens/registry.tsx`: Agents, Artifacts, Files, Source control, [Vault](screen-vault.md), Autopilot. More
on a phone has those of them that are not on its bar.
The first window of a new profile opens on [setup](setup.md#opening-by-itself), decided before the first paint (`beforeFirstPaint` in `lib/boot.ts`, awaited by `main.tsx`).
Who has no Setup tab gets, once, a tip on the rail's Settings button, `OnceTip`
`settings.intro` ("Make oIDE yours": go to Settings to configure your coding CLI and customize oIDE),
1.5 s after the privacy question is over in this window (answered, closed, or none to ask), never while Settings is open (on a phone it points at More). Who has the
[Setup tab](setup.md#the-tab-in-the-status-bar) gets `setup.resume` ("Finish setup any time") on that tab instead, never both; see
[design-system](design-system.md#teaching-tips).
`screens/registry.tsx` describes each screen: `title`, which `rail` item is current, the header kind
(`command`: command-bar trigger, Wall/Focus; no agent counters, the Wall shows those; `title`: screen title), `scopeSwitcher`
(Files, Source control), `commandTrigger` (a `title` header that also shows the command-bar trigger
with this placeholder; Files: "Search files, run a command, or jump to a session"), `customTitle` (screen fills `<HeaderSlot name="title">`, e.g. the Review
breadcrumb), `overlay` (Spawn renders as a dialog over the Wall), `fillsWindow` ([first-run setup](setup.md#the-screen): no rail, no status bar, no bar of a
phone, and `SetupHeader` in place of `Header`: logo, title, Skip setup, the orchestrator's button; the orchestrator's pinned panel, the command bar, `SignInDialog` and the lines at the bottom stay). Right of the logo, the header shows
`UpdateButton` (`components/frame/UpdateButton.tsx`, status from `lib/useUpdateStatus.ts`) only when
there is an update to act on: downloaded → "Update" opens a confirm (agents stop) and calls
`updates.install({ consent: true, from: 'header' })`; downloading → disabled "Downloading N%";
available with Download automatically off → "Update" starts the download; a build that cannot install
itself → "Update" opens the release page ([packaging](packaging.md#auto-update-m7)). At the right end, after the
screen's actions slot, the header itself (not a slot, so on every screen) shows the **orchestrator button**
(`components/frame/OrchestratorButton.tsx`, [orchestrator](orchestrator.md#the-top-bar-button)): a round 30 px
button with an animated circle of thin accent-coloured rings and no text, unlike every other header control; idle (turns
slowly), listening (one open circle that grows with the microphone level), thinking (twists faster), speaking (ripples),
driving (a green ring around it), paused (a dashed ring, still), an amber badge while a confirmation waits and a red one
after an error. A click opens its panel under it; the panel's pin turns it into a right sidebar beside every screen
(`AppFrame`'s `OrchestratorSidebar`, remembered in `localStorage`). Holding the button is push-to-talk, in web mode too. On touch devices the
[microphone button](voice-in.md#the-microphone-button) stands left of it. In a window under 700 px the command bar is an icon, the
project switcher a select, and the title and the actions slot shrink, so both buttons stay in view ([phone](phone.md#the-frame)). The status bar shows the
Session and Week plan meters of the account (`AccountChip` in `components/frame/AccountsUsage.tsx`, from
main's per-account windows, see [claude-accounts](claude-accounts.md)); hovering lists each window with its
reset time and countdown. Before main has a window it falls back to a single meter
(`components/frame/PlanUsage.tsx`: `latestPlanUsage(agents)` + `PlanUsageMeter`) when an agent's
`planUsage` (the CLI's `rate_limit_event`) carries a utilization; without one it shows only the
reset time, never a guessed percentage ("Context ring and plan usage" in the
[build brief](../raw/build-brief.md); [ADR 0007](../../adr/0007-plan-usage-meters-from-rate-limit-events.md)).
**Do not disturb** (`components/frame/NotificationsMenu.tsx`, the status bar bell): Pause notifications for 1 hour,
4 hours or until tomorrow (next 08:00 local; `snoozeEnd` in `packages/protocol/src/settings.ts`) sets `agents.notifications.snoozedUntil` (`lib/snooze.ts`; the orchestrator sets the same pause with [`notifications.pause`](orchestrator.md#every-command-oide_commands-and-oide_invoke)); while it is
in the future the bell is amber `bell-off` ("Notifications paused until 14:30"), the menu offers Resume
notifications, and main sends no desktop notification and no taskbar flash (toasts still show). The orchestrator says
nothing aloud either: what it is saying stops at once ([voice out](voice-out.md#what-is-spoken), the
[cloud voice](realtime-voice.md#what-it-may-do), the line of an approval countdown); it still listens, and its replies
show in the panel. One check for all of it: `notificationsPausedUntil` (`packages/protocol/src/settings.ts`). The menu opens
upward (`Menu side="top"`). While the orchestrator is on (`settings.orchestrator.enabled`) the menu says so with one disabled
line: "Also silences the orchestrator" under the choices, or "Pop-ups and orchestrator voice paused until 14:30" under
Resume. The orchestrator's panel shows "Voice paused until 14:30. Resume from the bell in the status bar." (on a phone "Resume in More › Status."; text, no
button). Both read `useSnoozedUntil` (`lib/snooze.ts`), which re-renders them when the pause ends. Command bar: "Pause
notifications for 1 hour" / "Resume notifications", also found by "voice", "orchestrator" and "speech". The bell and
that command are the only pause controls in the window (on a phone: Status and that command).

**Keyboard shortcuts overlay** (`components/ShortcutsOverlay.tsx`, `lib/shortcuts.ts`): `?` (`shortcuts.show`,
default `?`, rebindable; a single punctuation key matches by the character typed, Shift ignored, so `/` and `?` work on QWERTZ, AZERTY and Nordic layouts too; this also applies to extension `keybinding`s: `ctrl+shift+/` now means `Ctrl+/`, so extensions should bind the character typed, e.g. `ctrl+?`) outside text fields, editors and terminals, or the command bar's "Keyboard
shortcuts", opens a dialog with every keymap action grouped by scope (the current screen's group first), the
user's rebinds applied and marked "changed", a filter, and Edit in Settings (Settings › Keyboard shortcuts). Modal
keymap scope; Esc closes and restores focus. The macOS menu's Keyboard Shortcuts item still opens Settings.

**Status bar layout and what gives way** (`components/frame/StatusBar.tsx`, `CliStatus.tsx`, `AutopilotStatus.tsx`). The footer is a CSS container (`@container/status`), so its rules follow the bar's own width, and it is `justify-end`: should it ever be too narrow for what cannot shrink, it is cut at the left, never at the right. By priority:

- **Left: one Agent CLIs chip** (`AgentClis`, group "Agent CLIs"): a status dot per installed CLI (Claude Code always; Antigravity and Codex once found) and "3 CLIs", or the CLI's name when only one is installed ("Claude Code"). Hover and focus list each CLI's state; a click opens a popover (`role="dialog"` "Agent CLIs") with each CLI's version, state (Connected only once the sign-in is confirmed, "Checking sign-in…" or "Sign-in not checked" with a neutral dot before that ([claude-accounts](claude-accounts.md#what-the-cli-status-says-before-a-sign-in-is-known)), Signed out, Not found, Untested version, "Quota used up · resets in 6 d" / "Limit reached · resets in 3 h") and plan, a **Sign in** link when it is signed out, and **Settings** (Settings › Claude Code / Antigravity / Codex). Its footer has what a narrow bar hides: sessions · worktrees · subagents, "N projects open" and Tokens today (opens Usage). Arrow keys, Home / End and Tab move between its controls; Esc closes back to the chip.
- **A CLI that needs the person keeps its own warn chip** beside the summary, as before, so a problem never hides: "Sign in to Claude Code CLI" (sign-in terminal), "Claude Code CLI not found" or its untested version (Settings › Claude Code); "Sign in to Antigravity" / "Sign in to Codex" (their sign-in terminals, [antigravity](antigravity.md), [codex](codex.md)); "Antigravity quota used up · resets in 6 d 21 h" / "Codex limit reached · resets …" in amber (main's `CliInfo.rateLimitedUntil`, which main seeds at start from agents still rate-limited and clears when a turn goes through), with the plan's name and reset time in the tooltip, opening Settings › Antigravity / Codex; an untested Antigravity or Codex version. agy reports no usage meters, so there is no Session / Week meter for it.
- **"Vault locked · 3 waiting"** (`VaultStatus.tsx`, amber) comes next, while the [Vault](vault.md) is locked and agents of any project wait for it. A click opens the unlock dialog over the screen the person is on. It never shrinks. Locked with nobody waiting says nothing here, only on [the Line](screen-wall.md#what-clears-the-most). On a phone it is the first part of More › Status, with Unlock…, and lights the dot on More.
- **Middle: work in flight, which gives way.** The sessions · worktrees · subagents count sits inside the flexible spacer, so it only uses room nothing else needs and is the first to go (its title has the full text). Then the Autopilot and Landing groups (`min-w-0 shrink`) truncate their line, with the full line in a tooltip on hover and keyboard focus, while their Pause / Resume buttons and Autopilot's popover chevron stay whole. Under 1600px of bar, Landing names the step without the card's title ("Landing · checking · 2 waiting"); a [landing batch](verification.md#landing-batches) reads "Landing · checking 3 together · 2 waiting" at any width. Between the two, only while a [gate batch](verification.md#gate-batches) runs, "Checks · 3 together · 2 waiting" (`GateBatchStatus.tsx`, from the agents' check runs; waiting counts every queued run). After the CLI chip come two tabs of the same make (`DockTab.tsx`), each with its own ×: [unfinished setup](setup.md#the-tab-in-the-status-bar) (`SetupTab.tsx`), which never shrinks, then a minimized Spawn dialog ([screen-spawn](screen-spawn.md#keeping-what-the-user-typed)), whose text truncates. Under 1100px of bar both drop their icon, and Setup reads "2 of 6".
- **Right: always fully visible** (`shrink-0`): the plan meter(s), the **Codex meter** (`components/frame/CodexUsage.tsx`: "Codex 7d ▬ 12%", a bar for the usage window Codex itself reported (`CliInfo.usage`) that is closest to its limit, amber from 60%, windows whose reset time passed left out, none while signed out (main drops the windows on sign-out and on a plan change); its tooltip lists the plan type and every live window with its reset; it opens Settings › Codex), Tokens today, Claude Code's Rate limited notice (Antigravity agents are left out of it and of `usage.summary`'s `rateLimitResetAt`), the bell and "N projects open". Under 1100px of bar, Tokens today and "N projects open" hide (`@max-[1100px]/status:hidden`); both stay in the Agent CLIs popover, and tokens on the Usage screen. A teaching tip whose anchor is hidden waits until it shows; one already open when its anchor hides (the window narrowed) closes as "gone" (`OnceTip`), rather than pointing at an empty corner.

Sessions, worktrees, active subagents and open projects are counted from the live stores (`countAgents`, the same as the header), never from `usage.summary`, so the two never disagree; the reset time is time-only when under 24h away. `e2e/status-bar.spec.ts` fills the bar the way a person would (fake-claude reports a weekly window for the plan meter and hits its limit for Rate limited; a check that fails on main and on an agent's branch makes the gate record main as failing, so Autopilot holds, with [gate batches](verification.md#gate-batches) off in that project so the branch is checked alone; a Verified agent with main moved on puts Landing in "checking") and checks at 1280px that the plan meter, Rate limited, the bell and every Pause lie inside the footer, and at 900px that Tokens today and "projects open" hide and the Autopilot and Landing lines truncate. `pnpm dev:web` takes `?clis=all` (Antigravity and Codex signed in) or `?clis=problems` (Antigravity signed out, Codex at its limit) to show the chip, with `?autopilot=main-failing&landing=demo` for a full bar.

Extension UI lives in `src/extensions/` ([extensions](extensions.md#ui-contributions)): the
`extension` screen (`screens/Extension`, params `{ extension, panelId }`) shows a full-screen panel;
the rail lists those panels under the top group (`ExtensionRailItems`, a letter tile each, rail id
`extension`; on a phone More lists them by name); Focus's inspector adds a tab per inspector panel; `connectExtensions()` (boot) keeps
`useExtensions` (installed list, host state, panel requests) current, runs the panel bridge and
applies theme tokens.

**Add a screen**: add its id and params to `ScreenParams` in `stores/router.ts`, create
`screens/<Name>/index.tsx` with a default export, add an entry in `SCREENS`. Wave-1 screens are
placeholders marked `PLACEHOLDER` (the Wall placeholder lists agents with the shared components).

### Keymap

`lib/keymap.ts` holds every shortcut in one rebindable map (`DEFAULT_BINDINGS`, which is `DEFAULT_KEYBINDINGS` from `@oide/protocol` so main's macOS menu bar shows the same keys, see [app-menu](app-menu.md)): J next agent,
K previous, N next that needs you, Y allow, D deny, Esc back, Mod+K command bar, Mod+Enter send,
Shift+Tab switch mode, Alt+←/→ history, Mod+Shift+N new window, Mod+Shift+F search in files and Mod+Shift+V Markdown preview / edit (Files screen scope), Mod+Shift+H the artifact Agent panel's History and Mod+Alt+←/→ its previous / next conversation (Artifacts open view). `Mod` is Cmd on macOS, Ctrl elsewhere. It listens on the
renderer window only (never OS-global). The mouse's back / forward side buttons (`MouseEvent.button`
3 / 4, `MOUSE_NAV_ACTIONS`) run `nav.back` / `nav.forward` through the same scopes, so they step
through the router history like Alt+←/→ (also inside inputs and editors), and a modal scope blocks
them too. `attach` handles them on `mouseup` in the capture phase and swallows the matching
`mousedown` / `auxclick`. Presses inside sandboxed extension iframes never reach the window. Screens
activate a scope while mounted:

```ts
useKeymapScope('focus', { 'agent.next': () => …, 'permission.allow': () => … });
useKeymapScope('my-dialog', {}, { modal: true }); // blocks scopes underneath
```

A single (unchorded) key typed inside an open modal dialog (`[aria-modal="true"]`, every `Dialog`)
never reaches the scopes behind it unless the dialog pushed a modal scope of its own: Y in an image
preview must not approve a permission the dialog hides. Chorded shortcuts (Mod+K) still work.
Composers, the command bar, the board's title fields, Files (new / rename, search), Spawn's context
chips and the comment forms ignore Enter and Esc while an input method is composing (`lib/ime.ts`),
so committing or cancelling a Japanese, Chinese or Korean candidate never sends, saves or closes.

The newest scope wins; a handler returning `false` falls through. Unchorded keys inside inputs,
textareas, selects and contenteditable are ignored, and so is anything inside a Monaco editor
(`.monaco-editor`: its EditContext input is a plain div), a contenteditable ancestor or Excalidraw
(`.excalidraw`, `.excalidraw-wysiwyg`) (`EDITOR_CONTAINER_SELECTOR`); chorded ones (Ctrl/Cmd/Alt) still fire.
Rebinds live in Settings (`keybindings`: action → combos, only changed actions; `[]` unbinds): `keymap.rebind`,
`assign` (takes a combo from the actions that had it) and `resetBinding` send a patch through
`settings.update`, and `settings.changed` feeds `keymap.setOverrides`. Combos are saved portable
(`portableCombo`: Ctrl on Windows/Linux, Cmd on macOS → `Mod`). Rebinds from older builds' localStorage are
moved into Settings once. Settings › Keyboard shortcuts is the editor ([screen-settings](screen-settings.md)).
Extensions' `contributes.commands[].keybinding` are registered with `keymap.define`.
`keymap.trigger(action)` runs an action through the scopes without a key press (the macOS menu bar's
Back, Forward, Next Agent and Toggle Terminal); it returns false when no active scope handles it.

### Command bar

`lib/commands.ts` is the registry (`commands.register(cmd | cmd[])` returns an unregister) with a
fuzzy filter. Core commands (`lib/coreCommands.ts`): Spawn an agent, Jump to session… (switches the
bar to an agent list), Next agent that needs you, Go to each screen, Search in files, Show all
projects, Open project.
Extension commands from `extensions.installed` (extensions on somewhere) run through
`extensions.runCommand`, with `{ agentId }` as the argument in Focus; panels add "Open <title>" and
contributed themes add "Next accent colour" (`extensions/commands.ts`). Main can run any command with
the `command.invoke` event. Typing in command mode also offers matching sessions.

**Quick open** (`lib/quickOpen.ts`, VS Code style). Plain text searches file names in the checkout
Files shows for each project in scope (`files.findByName`, ranked in main: exact name > name prefix >
name substring > name subsequence > path, shorter paths first; recently opened files first) and the
rows come in sections: Recently opened, Files, the command groups, Sessions. Each group has one heading, in the order of its
best match (`byGroup`). Commands lead when the
text is part of a command title ("marketpl" still runs Go to Marketplace on Enter). A `>` prefix
lists commands only; `name:42` or `name:42:7` opens at that line. The empty query lists recently
opened files above the commands. Enter on a file asks Files to open it (`filesStore.requestOpen`):
Files switches the project to that checkout, opens the tab and reveals the row in the tree. Main keeps
one index per checkout (`git ls-files --cached` plus untracked, not ignored files and minus deleted
ones from `git status -uall`; a folder walk outside git), built on first use and marked dirty by the checkout watchers (`GitService.onCheckoutChange`);
queries use the old list while it rebuilds. Timings: [screen-files](screen-files.md#performance).

While a debounced file search for the current query is pending and nothing else matches, the list
shows "Searching files…" rather than "No matches". The highlighted row is clamped to a real row, so an
arrow key pressed before file results arrive cannot leave the selection at -1 and break Enter.

## Tests

- Unit (Vitest): `ipc/router.test.ts` (routing, validation, error codes, sender check, emitter,
  batching), `security/paths.test.ts` (traversal, junction/symlink escapes, prefix siblings, case
  rules, URL allow-list), `services/terminals.test.ts` (fake pty), `lib/keymap.test.ts`,
  `lib/commands.test.ts`, `stores/agents.test.ts`; `packages/ui/src/ContextRing.test.ts`.
- Integration (`test/integration/`): the services layer in plain Node against fake-claude; see
  [testing](testing.md).
- E2E (`pnpm --filter @oide/desktop e2e`): window title and web preferences, no Node globals and
  only `window.oide`, CSP blocks string eval and inline scripts, `not_found` / `invalid_input`
  / `forbidden` codes over real IPC, rail navigation with `aria-current`, Alt+← history, Ctrl+K,
  no console errors; `agents.spec.ts` drives a real agent (fake-claude) to a permission prompt on its
  tile and on to ready for review. It writes `test-results/wall-frame.png` for comparison with the canvas.
- On Windows, run Vitest from a shell whose cwd uses an upper-case drive letter (`C:\…`); a
  lower-case `c:` cwd loads vitest twice and every suite fails with "reading 'config'".

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `commandbar.intro` (the header's command bar trigger, 3 s after the privacy question is over, so the first tip, on Settings or on the Setup tab, comes before it), `setup.resume` (the [Setup tab](setup.md#the-tab-in-the-status-bar)) and, in the status bar, `status.plan-meter`, `status.rate-limited`, `status.usage` (Tokens today; it waits while a narrow bar hides Tokens today) and `status.notifications` (the bell).
