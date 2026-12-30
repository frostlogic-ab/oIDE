# Reliability and diagnostics

How oIDE stays up when something breaks, and how a user (or a bug report) finds out what broke.
Code: `apps/desktop/src/main/reliability/` (plain Node, unit-tested), wired in `src/main/index.ts`,
`services/core.ts` and `services/agents.ts`; renderer pieces in `components/ErrorBoundary.tsx`,
`lib/errorReport.ts`, `stores/extensionHosts.ts` and Settings › Diagnostics. Related:
[desktop-shell](desktop-shell.md), [agent-supervisor](agent-supervisor.md), [extensions](extensions.md),
[storage](storage.md), [security](security.md) (redaction, crash reports), [testing](testing.md).

## Crash isolation

The main process owns agents, worktrees, the database and the extension host (build brief,
"Process model"). The renderer only draws, so its failures never reach them.

| Failure | What happens | Where |
| --- | --- | --- |
| Renderer process gone (`render-process-gone`, not `clean-exit`) | Logged (+ opt-in crash summary); the page reloads after 250 ms (doubling per crash); stores rehydrate from `agents.list` and `agents.events`. More than 3 crashes in 60 s: a static error page plus a dialog (Reload window / Quit). Never reloads once quit started (`before-quit`). | `renderer-watchdog.ts` (`CrashLoopGuard`, `watchRenderer`) |
| Window unresponsive | Logged; one dialog "Wait / Reload window"; agents keep running | same |
| Event sent to a crashed or reloading page | `emit` catches `send` errors; agent events keep flowing to the store | `ipc/emit.ts` |
| Screen render error | Per-screen error boundary: "Try again" (re-mount), "Reload window", "Copy error report"; the rail and other screens keep working; a sanitized report goes to `renderer.log` (`app.reportError`) | `components/ErrorBoundary.tsx` |
| Extension host crash | `ExtensionHostClient` restarts with backoff (0.5 s doubling, max 5 in 2 min, then `failed`); main emits `extensions.hostState`; the renderer store marks that extension's panels reloading (`usePanelReloading(panelId)`), toasts once, and again when it is back; one that failed for good is the extension's error status with Restart ([extensions](extensions.md#status-ctx-status)); `extension-host.log` records it | `packages/extension-host/src/host-client.ts`, `stores/extensionHosts.ts` |
| File watcher process exits, freezes or loses its backend | Killed (SIGKILL) and replaced; each checkout is watched again after a growing wait (from 1 s) and reports one change with unknown paths; logged with the reason, plus an opt-in error report. Main and the agents never wait for it ([below](#the-file-watcher-process)) | `main/watcher/watcher-process.ts`, `services/git.ts` (`watchLost`) |
| CLI process exits | Tile shows "The claude process exited with code N" and Resume (`--resume <session>`); per-agent log records the status change with the exit code | `screens/Wall/components/TileBody.tsx`, `services/agents.ts` |
| Main-process exception / unhandled rejection | Logged and (opt-in) summarized; the process keeps running so agents are not killed | `index.ts` |
| MCP server cannot bind | 3 tries; then the app starts without it, a notice explains, `agents.spawn` refuses with `unavailable` (permission prompts need it); every launch (spawn, resume, relaunch) goes through `guardedBroker`, which refuses too, and `restore()` leaves working agents stopped and resumes them on the next good start; Diagnostics shows "Not listening" | `services/core.ts`, `services/agents.ts` |
| Database cannot open | See "Database failures" below; never silently replaced | `db-recovery.ts` |
| Event append fails (disk full, database locked) | Agents keep running and live events still reach the window. Failed events wait in a bounded queue (5000, oldest dropped and counted) and are written in order once writes work; other row errors are dropped and reported, never retried in a loop. One notice per failure kind (again after 10 min), and "saved again" when it recovers | `storage-errors.ts` (`StorageErrorReporter`, `BufferedWriter`) |

### The file watcher process

`main/watcher/` ([ADR 0071](../../adr/0071-file-watching-runs-in-its-own-process.md)) runs `@parcel/watcher` in a child process, because
its native code can block the calling thread forever. No other file may load the library (`test/parcel-watcher-one-place.test.ts`).
`services/core.ts` makes one `WatcherProcess` from `Platform.forkWatcher` (Electron and web mode set it) and hands its `watch` to
`GitService`. Without a `forkWatcher`, or without `background`, nothing is watched, unless a test passes `opts.watch`.

- `watcher-process.ts`, main's side: `new WatcherProcess({ fork, pingMs, timeoutMs, log, onLost })` with `watch` (a `WatchFn`) and `dispose()`.
  `nodeWatcherHelper` and `utilityProcessWatcherHelper` start the child. `watch-worker.ts` is the child, `watch-messages.ts` the Zod
  schemas both sides check with.
- One child for all folders, started on the first subscribe. A ping every 5 s; after 20 s of silence it counts as frozen. Only pings
  main really sent count, so a sleeping laptop does not kill a healthy child.
- When it exits, freezes or loses its watcher thread (`Unable to poll`): SIGKILL, one `onError` for each running subscription,
  `WatcherLostError` for each starting one. The next subscribe starts another child; the waiting between tries is the caller's
  ([git-worktrees](git-worktrees.md), `GitService.watchLost`).
- On Windows a folder counts as watched a moment too early: the library's `subscribe` only queues the call that asks Windows for
  changes (`QueueUserAPC` in its `WindowsBackend.cc`, 2.6.0), and its own thread makes that call. What changes in between is never
  reported, and on a busy computer that moment gets longer. oIDE does nothing about it: everything in it that hears of a change
  looks at the whole checkout again, so the next change makes up for the missed one. Only an extension that uses the reported paths
  can miss one. On Linux and macOS `subscribe` itself starts the watching, so there is no such gap.
- `unsubscribe()` waits until the child let go of the folder, at most the timeout; `dispose()` kills the child and settles everything.
- The child ends with oIDE, also when it is blocked: a thread in it checks oIDE's pid every second.
- Quit: `dispose` in `services/core.ts` begins `git.dispose()`, then ends the child, then waits for both. The other way round a
  frozen child would hold up git, and with it the 7 s shutdown step.
- `main.log`: `file watcher process started` with the pid of each child, `file watcher process is watching` once it watches its first
  folder (its native library loaded; the [packaged watcher check](packaging.md#the-packaged-watcher-check) reads this line), and
  `file watcher process lost` with the pid and the
  `reason` (`exited`, `not-answering`, `backend-error`). The reason alone goes into an error report ([telemetry](telemetry.md#errors)):
  Electron's `child-process-gone` handler leaves out killed processes.

### Database failures

`openWithRecovery` (main, before services start) classifies the error and shows a native dialog
whose default is always the safe choice:

- `locked` (another program holds the file): Retry / Quit. No copy is made.
- `corrupt` ("file is not a database", "malformed"): the database and its `-wal` / `-shm` are first
  copied to `<userData>/backups/oide.db.failed-<time>`; then Quit (default) / Open backups folder /
  Start with a new database. The last one moves the damaged files to `backups/oide.db.corrupt-<time>`
  (nothing is deleted) and opens a fresh database.
- `newer-schema`: Quit (update oIDE). `disk-full`: Retry / Quit. `permission` / other: Retry / Open
  data folder / Quit.

`packages/store` `openDatabase` now closes the SQLite handle when setup fails, so a damaged file is
not left locked on Windows and can be moved aside.

## Logging

`LogManager` writes rotating files in `<userData>/logs/`:

```
main.log                 main process (startup, IPC errors, crashes, shutdown steps)
renderer.log             screen error boundary reports
extension-host.log       extension host start / crash / restart / failed
agents/<agentId>.log     per-agent supervisor log: status changes, exit codes, error codes (no prompts or output)
```

- Levels `debug` / `info` / `warn` / `error`; default `info`, `OIDE_DEBUG=1` → `debug` and console
  mirroring, `OIDE_LOG_LEVEL=<level>` overrides. Warnings and errors also reach the console.
- Rotation at 5 MB (`main.log` → `main.1.log` → `main.2.log`, 3 kept); files untouched for 14 days are
  deleted at startup (also under `agents/`).
- Buffered writes (250 ms, errors flushed at once) that never throw: a failed write (disk full)
  pauses file logging for a minute and falls back to the console. Diagnostics shows it.
- Every line goes through the `Redactor` (see [security](security.md#logs-and-redaction)).
  Known secret values are registered with it as they appear: each agent's MCP secret and secret env
  when it is registered with the MCP server (`guardedBroker`), and every keychain value read in main
  (`redactSecretReads` over the secret store: custom model keys, extension secrets, MCP OAuth tokens,
  custom server env secrets; token JSON registers its secret-looking fields).
- Line breaks inside a logged value (`\n`, `\r`, U+0085, U+2028, U+2029) become an indented
  continuation line, so every entry, and only an entry, starts with its timestamp; screen error
  reports are capped at 20 a minute (SEC-35).
- Settings › Diagnostics › **Open logs folder** (`app.openLogsFolder`).

## Crash reports (opt-in, local only)

These are the local summaries. Sending scrubbed error reports to Umami is a separate opt-in
(`privacy.errorReports`, see [telemetry](telemetry.md)); it reuses this page's redactor.

Settings › Privacy › Crash reports (`settings.ui.crashReports`, default **off**). v1 never uploads
anything; there is no crash server. When on:

- oIDE writes JSON summaries to `<userData>/crash-reports/` for main exceptions, renderer gone /
  unresponsive, child processes gone (GPU, utility) and extension host crashes: kind, reason, exit
  code, app / Electron / Node versions, OS, uptime, and a stack reduced to function names and file
  base names. Messages are redacted, then every path and every quoted string is removed. 20 kept.
- Electron's `crashReporter` starts with `uploadToServer: false`; minidumps go to
  `crash-reports/native/` (5 kept). Minidumps can hold fragments of process memory, so they stay on
  the machine and are deleted when the setting is turned off.
- The preference is mirrored to `<userData>/privacy.json` so the native reporter can start before the
  app is ready on the next launch; the database setting is the source of truth.

## Resource hygiene

- **Event buffers** (renderer `stores/agents.ts`): live tail of `MAX_EVENTS_PER_AGENT` (2000) per
  agent. Focus pages history in from SQLite (`agents.events`); while it is open the cap is
  `MAX_RETAINED_EVENTS` (10 000, newest kept, `loadOlderEvents` returns 0 at the cap) and live events
  no longer push history out. Leaving Focus calls `releaseHistory`, back to the tail.
- **Monaco**: loaded lazily (`screens/Files/monaco/setup.ts`), one editor instance for Files (models per
  tab, disposed when the tab closes), one diff editor in Review split view, disposed on unmount.
- **Graceful shutdown** (`shutdown.ts` `runShutdown`): `before-quit` stops crash reloads; `will-quit`
  flushes the last agent events, then runs quit hooks **in order** (each ≤ 7 s, total ≤ 12 s, failures
  and timeouts logged, the next step still runs): terminals → services (`mcp.close` denies pending
  prompts, agents stopped with sessions resumable, git watchers closed and **in-flight git work
  awaited** (≤ 5 s; a running `git diff` keeps a worktree locked on Windows), extension host, proxy,
  database) → logs flushed → `app.exit`. The old 3 s cap was shorter than the agents' 3 s grace +
  `killTree`, so CLI processes could outlive the app.
- **Process trees**: `killTree` (agent-core) and setup commands (`packages/git` `runStream`) end the
  whole tree on Windows with `%SystemRoot%\System32\taskkill.exe /T /F` (absolute path, SEC-01), so a
  `npm install` started by `.oide/setup` does not keep running and keep files open.

## Windows

- **Worktree folders a program holds open** (the full story: [git-worktrees, "Why a worktree can't
  be deleted on Windows"](git-worktrees.md#why-a-worktree-cant-be-deleted-on-windows)):
  `WorktreeManager.remove` deletes the folder with `fs.rm` and a few whole-tree retries. If a program
  still holds it (`EBUSY`) or Windows denies a file (`EPERM`/`EACCES`/`ENOTEMPTY` after the retries),
  `services/agents.ts` removes the agent anyway, records the path in `<userData>/pending-cleanup.json`
  (`CleanupQueue`), and runs the holder scan (`reliability/folder-holders.ts`, only on failure,
  25 s timeout, same-user processes, executable names only; on Windows a PowerShell script that
  runs no cmdlet, with module autoloading off and only Windows' own modules on `PSModulePath`, so
  installed modules never slow it down, typically 1-2 s): "Docker Desktop
  (com.docker.backend.exe) still has this folder open. Quit it, and oIDE will finish removing the
  folder." Without holders the notice stays generic. `CleanupScheduler` retries every 5 minutes
  (per-folder backoff 5 min × 2ⁿ, at most 2 h) and at every start, in the background once the window is open (then
  `git worktree prune`; [git-worktrees › Start-up cleanup](git-worktrees.md#start-up-cleanup)); a
  success says "Finished removing <name>". Any other error that leaves a worktree folder on disk inside oIDE's
  worktree roots is queued too (`lastError: 'other'`: a git timeout, `worktree prune` failing). After 20 tries (3 for
  an `other` error) oIDE stops trying on its own and says so, but the entry is **kept**, marked `gaveUp`: the
  background tick and the start-up run skip it, Settings › Diagnostics still lists it ("oIDE stopped trying"), and
  Retry now still tries it (scheduling the same folder again starts it afresh). A gave-up folder the person deleted
  themselves is dropped from the list by the next start or tick, with no notice. The same 5-minute tick then runs the
  archived-agent worktree sweep and the worktree-trash sweep (`CleanupScheduler` `sweep`, one run at a time), so
  Clean up "After 7 days" and a failed or interrupted delete never wait for a restart
  ([git-worktrees](git-worktrees.md#how-a-worktree-is-deleted)).
  Settings › Diagnostics › Folders waiting to be removed lists them with **Retry now** and **Show
  holders** (`app.pendingCleanups`, `app.retryCleanup`, `app.cleanupHolders`; main accepts only paths
  already in the queue). After an agent stops or is archived, the same scan warns in the agent's log
  when another program still holds its worktree; oIDE never ends programs it did not start.
- **Long paths**: git runs with `core.longpaths=true` on Windows (packages/git).
- **Non-ASCII and spaces**: Node 24.11's `fs.rmSync` silently does nothing for paths with non-ASCII
  characters on Windows (no error). `reliability/fs-safe.ts` `removeSync` checks and falls back to
  `unlinkSync` / `rmdirSync`; `packages/store` prunes backups with `unlinkSync`; async `fs.promises.rm`
  is not affected. Tests use userData and project paths with spaces, `ü` and `文` (logger, crash
  reports, db recovery, cleanup queue, e2e).

## Startup diagnostics

Settings › Diagnostics (`app.diagnostics` → `Diagnostics { generatedAt, checks[], report }`):

| Check | OK when |
| --- | --- |
| oIDE | app, Electron, Node versions, OS (info) |
| Shell PATH | the login shell's PATH was read (`added` or `unchanged`); warn on `timeout` / `failed` (tools the shell adds may look missing); info when skipped (Windows, dev) |
| Claude Code CLI | found and in `TESTED_CLI_RANGE` (warn outside, error when missing) |
| git | ≥ 2.38 (`merge-tree --write-tree`, used by overlap checks and merge previews) |
| GitHub CLI (gh) | present (warn: Open pull request needs it) |
| Node.js | present on PATH (warn: built-in extension servers that run on Node need it) |
| Secure storage | `safeStorage` available |
| Database | path and size (db + WAL) |
| oIDE MCP server | listening on 127.0.0.1:<port> |
| Logs / Crash reports / App data | folder, file logging working, on/off |

Tools are resolved to absolute paths from PATH (never the cwd) and only run with `--version`
(5 s timeout). A git or gh that is missing, cannot run or (git) is too old may have been installed since oIDE
started, which this process's PATH does not say. `runVersion` then looks where the installers put it
(`toolInstallDirs` in `packages/git/src/bin.ts`), takes one that is better and puts its folder on oIDE's PATH:
git's first, gh's last. All values are redacted (home → `~`, userData → `<userData>`), so **Copy report** is
safe to paste into an issue. The App data row is the one place that shows where userData lives: as
`~/…` when it is inside the home folder, and as `<userData>` ("Outside the home folder") otherwise,
so a custom or temp folder (`/tmp/…`, `/var/folders/…`) never appears as a raw path
(`appDataLocation` in `reliability/diagnostics.ts`). Windows 8.3 short names (`C:\Users\RUNNER~1\…`,
common under `%TEMP%`) are expanded with `realpathSync.native` first so they still match home. The
general log redactor does not expand 8.3 names: a short-name home path in a log line is not caught.

## Startup phases

Every start writes one `startup phases` line to the main log (`main.log` in the logs folder, Help ›
Open logs folder) when the first window has loaded. `StartupTimer` (`reliability/startup-timing.ts`)
marks the end of each phase with `performance.now()`; a phase lasts from the previous mark (the first
from the process's start), so the phases add up to `totalMs`. Names and whole ms only, never paths:

```
startup phases {"totalMs":4210,"createServicesMs":2900,"windowMs":620,"phases":"whenReady 410 · hardenApp 3 · db.open 35 · shellPath.apply 240 · services.build 180 · projects.restore 4 · compact 12 · artifacts.rescan 90 · …"}
```

| Phase | Ends when |
| --- | --- |
| `whenReady`, `hardenApp`, `db.open`, `shellPath.apply` | Electron is ready, the session is hardened, the database is open, the shell PATH is applied (`main/index.ts`) |
| `services.build` | every service is constructed (start of the `// startup` block of `services/core.ts`) |
| `projects.restore`, `compact`, `artifacts.rescan`, `boardFollow.start`, `extensions.start`, `agents.restore`, `agents.afterRestore`, `retrieval.recover`, `videoExport.recover`, `reviewer.recover` | each await of that startup block (the pending worktree deletes, `git worktree prune` and the orphan scan are not in it: they run in the background after `agents.restore`, [git-worktrees › Start-up cleanup](git-worktrees.md#start-up-cleanup)) |
| `services.finish` | `createServices` returned (protocol handlers, the updater) |
| `window.create`, `window` | the first window is created; it fired `did-finish-load` (`loadApp` resolves then) |

`createServicesMs` (from `shellPath.apply` to `services.finish`) and `windowMs` (from `services.finish`
to `window`) are also sent on `app_started` as `services_ms` and `window_ms` when analytics is on
([telemetry](telemetry.md)). Every await in the startup block holds up the first window, so the line
shows which one makes a start slow.

## Tests

- Unit: `reliability/*.test.ts` (redaction, logger rotation / retention / disk errors / unicode,
  crash summaries stripped and pruned, watchdog reload / crash loop / unresponsive, DB recovery with a
  real damaged file, storage queue, cleanup queue, shutdown ordering and timeouts, diagnostics),
  `services/git.test.ts` (dispose awaits in-flight diff refreshes and closes watchers; a watcher that reports
  an error is started again with growing waits),
  `watcher/watcher-process.test.ts` (the real worker in a real Node process: killed, stopped with SIGSTOP, blocked, orphaned; a fake
  child for the library's own errors),
  `test/integration/worktree-watch.test.ts` (an agent's worktree is watched from its start and after a restart, never in an untrusted project),
  `components/ErrorBoundary.test.tsx`, `stores/reliability.test.ts` (event caps, extension host states).
- E2E `apps/desktop/e2e/reliability.spec.ts`: an agent waits on a permission prompt, the renderer is
  killed (SIGKILL on its pid from main; not `forcefullyCrashRenderer()`, which on Linux makes the
  renderer crash itself, so the kernel writes a core dump first and the process outlives every
  timeout on CI), the window reloads by itself, the prompt is back, answering
  it finishes the run (same live process), and `main.log` / `agents/<id>.log` record it without the
  home path. Also Diagnostics over IPC and in Settings, and `app.reportError` reaching `renderer.log`.
  userData and the repo have spaces and non-ASCII names. The e2e userData is a temp folder, which is
  outside home on Linux and macOS and an 8.3 short path on Windows runners, so the "no raw userData
  in the report" check covers both App data cases. The crash test waits for main to see
  `render-process-gone` and the next `did-finish-load` (a plain "not crashed, not loading" check can
  pass before the kill lands), and caps each `executeJavaScript` call at 3 s, since a call sent to the
  dying frame never settles. Before that test, the file watcher's utility process is killed (SIGKILL on the pid
  `app.getAppMetrics()` gives): exactly one other starts, and two edits in an agent's worktree show in its tile's diff counts.
  Two, because the first may be seen by the one look at every folder after a restart.
- E2E `apps/desktop/e2e/web-watcher.spec.ts`, on the built web server ([web-mode](web-mode.md#end-to-end-tests)): the watcher
  process is frozen (SIGSTOP) and killed (SIGKILL). `/_oide/health` answers 200 within 2 s all along, another process
  replaces it without a restart of the server, the old one is gone, and diff counts and quick open follow file changes again.
  What a stray signal to the library's own thread does was checked by hand, since it depends on timing
  ([log, 2026-12-29](../log/2026-12-29-the-server-keeps-answering-without-its-file-watcher.md)).
