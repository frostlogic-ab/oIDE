# Packaging, updates and CI

How oIDE becomes installers and how CI checks every change. Config lives in
`apps/desktop/electron-builder.yml` and `.github/workflows/`. App structure: [desktop-shell](desktop-shell.md).
Source: "Packaging, updates and CI" in the [build brief](../raw/build-brief.md).

## What ships

electron-vite bundles everything into `apps/desktop/out/` (main ESM, preload CJS, renderer assets).
Workspace packages (`@oide/*`, TypeScript source, ADR 0002), React, zod and the other renderer/main
libraries are **devDependencies** of `@oide/desktop`, so they are bundled and never packaged.
`dependencies` holds only what must exist at runtime as real modules:

| Dependency | Why it is not bundled |
| --- | --- |
| `@lydell/node-pty` | Native N-API prebuild per platform (ADR 0003), loaded lazily |
| `@parcel/watcher` | Native N-API prebuild per platform, loaded only by `watch-worker.js`, an entry of its own in `out/main` and `out/server` ([the file watcher process](reliability.md#the-file-watcher-process)) |
| `electron-updater` | Auto-update runtime |

**The PDF reader** ([research](research.md#the-reader-web_read)) is bundled: `pdfjs-dist` is a devDependency, and only `pdf-worker.js`, an entry of its own in `out/main` and
`out/server`, holds it (3.1 MB). `apps/desktop/pdf-cmaps.ts` puts its character maps next to it as `pdf-cmaps/` (1.2 MB, with Adobe's licence); the process reads
them from inside the asar. Together 4.3 MB in each, about 1.7 MB of an installer or the server image. `.pnpmfile.cjs` leaves out pdf.js's optional `@napi-rs/canvas`, which only
drawing needs (35 MB of native code per CPU).

`asarUnpack` keeps `@lydell/node-pty*`, `@parcel/watcher*` and any `*.node` outside the asar so they
can be loaded. `npmRebuild: false`: both natives are N-API prebuilds and work in Electron unchanged.

**Both CPUs from one computer.** Every build makes an x64 and an arm64 app, but pnpm installs only the prebuilt packages
of the computer it runs on. `pnpm.supportedArchitectures` in the root `package.json` therefore asks for both CPUs (of this
system), and three `!…${arch}…` patterns under `files` in `electron-builder.yml` keep the other CPU's binaries out of each
app. Until 2026-12-29 the arm64 app for Linux had x64 binaries only, so no terminal, file watcher or voice; Windows arm64 and
macOS x64 were installed and packaged the same way. A new native dependency with a package per CPU needs a pattern there too.

`node:sqlite` is built into Electron's Node (ADR 0001). `electronVersion` is pinned in the config
because the hoisted `node_modules` layout keeps electron-builder from reading it; bump it together
with the `electron` devDependency. `tslib` is an explicit devDependency because pnpm's hoisted linker
otherwise skips it (it is only reachable through optional wasm packages) and electron-builder needs it.

## File associations

`nsis.include: build/installer.nsh` adds the Windows installer's "Default editor" page (oIDE as the
default app for .js/.ts/.html/.css/.md, off by default; Open with always) and its uninstall steps.
`mac.fileAssociations` / `linux.fileAssociations` register oIDE as an alternate editor. Details:
[file associations](file-associations.md).

## Targets

| OS | Artifacts | Signing |
| --- | --- | --- |
| Windows x64/arm64 | NSIS installer (per-user, choose folder), zip | Unsigned unless release secrets exist (Azure Trusted Signing or a certificate) |
| macOS arm64/x64 | dmg, zip (for updates) | Unsigned by default (`identity: null`); hardened runtime on with `build/entitlements.mac.plist` (JIT, native modules, and `audio-input` plus `NSMicrophoneUsageDescription` for [voice in](voice-in.md)); release CI signs and notarizes when the Apple secrets exist |
| Linux x64/arm64 | AppImage, deb, rpm | Optional GPG `.asc` + `SHA256SUMS` on the release; Flatpak after v1 |

`appId: dev.oide.app`, `productName: oIDE`, output `apps/desktop/release/<version>/`.

## Electron fuses

Set by electron-builder at package time (`electronFuses`):

| Fuse | Value | Effect |
| --- | --- | --- |
| RunAsNode | off | `ELECTRON_RUN_AS_NODE` cannot turn the app into a Node runtime |
| EnableNodeOptionsEnvironmentVariable | off | `NODE_OPTIONS` is ignored |
| EnableNodeCliInspectArguments | off | `--inspect` and friends are ignored |
| EnableEmbeddedAsarIntegrityValidation | on | the app refuses a tampered `app.asar` |
| OnlyLoadAppFromAsar | on | code only loads from the asar |
| EnableCookieEncryption | on | cookies encrypted with the OS keychain key |

GrantFileProtocolExtraPrivileges stays at its default: the renderer is loaded from `file://` with ES
module scripts, which needs it. Because Node inspection is fused off, Playwright cannot drive a
packaged build; e2e tests run against `out/` (unpackaged), and a packaged build can be inspected with
`--remote-debugging-port`.

### The packaged watcher check

The [file watcher process](reliability.md#the-file-watcher-process) loads its native module from outside the asar. When that fails,
oIDE starts all the same and no longer notices changed files, and the e2e tests (unpackaged) do not see it. So
`node tools/watcher-check/packaged.mjs <folder with the unpacked apps>` checks a packaged build:

- For every unpacked app in the folder: `app.asar` holds `out/main/watch-worker.js`, and `@parcel/watcher` and its prebuilt binary for
  that system and CPU lie in `app.asar.unpacked` (and the archive lists them as unpacked).
- On Linux, the app of the computer's own CPU is started with a temporary home and profile (`OIDE_USER_DATA`) that has one trusted
  project. Within 60 s `main.log` must say `file watcher process is watching`: the line comes after the native module loaded and
  the project's folder is watched (`file watcher process started` comes before that, so it proves nothing). `file watcher failed` or
  `file watcher process lost` fails the check at once. The packaged app has no test switch for this. Without a display the
  script uses Chromium's headless one. Windows and macOS: files only.

`release.yml` runs it (under `xvfb-run` on Linux) in the step before "Package", on an unpacked build of its own
(`--dir --x64 --arm64 --publish never`, about half a minute, output in `release/check`, deleted afterwards). Why not an `afterPack` hook:

- electron-builder packs, builds and uploads one CPU after the other, so x64 installers could be uploaded before the hook sees arm64.
- `afterPack` runs before the fuses are set, so it would start another app than the one that ships.
- A hook would also run in every local `pnpm dist`.

The price: the checked app is not the very same folder as the uploaded one, but it is packed by the same configuration from the same `out/`
and `node_modules`. Only signing and the feed options differ. After a local `dist`, run it on `apps/desktop/release/<version>`.

## Auto-update (M7)

After an update installs, the first start shows the new versions' changelog: see [whats-new](whats-new.md).

`apps/desktop/src/main/services/updater.ts` (`UpdaterService`) wraps electron-updater (lazy
`import('electron-updater')`, externalized from the main bundle). Created in `services/index.ts` as
`services.updates` (Electron only; plain-Node integration tests have none and `handlers/updates.ts`
answers `disabled`). Renderer: Settings › Updates ([screen-settings](screen-settings.md)) and the
header Update button ([desktop-shell](desktop-shell.md)).

- **Download and install** ([ADR 0018](../../adr/0018-updates-download-and-install-on-quit-by-default.md)).
  - Download automatically (`settings.updates.downloadAutomatically`, default on): a check that finds
    an update this build can install calls `download()` itself (electron-updater's `autoDownload`
    stays off). Turning it on while an update waits starts the download. Off: Download in Settings
    or the header Update button.
  - Install when oIDE closes (`settings.updates.installOnQuit`, default on): electron-updater's
    `autoInstallOnAppQuit`, which runs the installer silently on the app's `quit` event when the exit
    code is 0. That event fires after every quit hook (pending permissions deny, agents stop) once
    main calls `app.exit(0)`. The `updates` quit hook calls `prepareQuit()`, which settles the flag
    and reports `update_install_started { trigger: 'quit' }`. Windows/Linux: electron-updater adds
    its quit handler right after a download only if the flag is on, so the flag stays on until then
    and follows the setting afterwards (the handler reads it again at quit). macOS: the flag decides
    at download time whether Squirrel.Mac takes the update, so it follows the setting throughout and
    turning it off after a download applies from the next update.
  - Restart now is always a click plus a confirm: the header Update button or Restart to update in
    Settings (`updates.install` with `consent: true` and `from: 'header' | 'settings'`), which runs
    `quitAndInstall(false, true)`: oIDE quits through the normal quit hooks (agents resume after the
    restart), the installer runs and oIDE starts again.
- **Checks.** With Settings › Updates › Check automatically on (default), 15 s after the window has
  loaded (its first `did-finish-load`, so electron-updater is not even imported during start-up) and
  every 6 h; Check now at any time. `lastCheckedAt` is kept in `<userData>/updates.json`.
- **Channels.** `settings.updates.channel`: `stable` → `channel = latest`, no prereleases; `beta` →
  `channel = beta`, `allowPrerelease`. `allowDowngrade` stays off on both, so moving from beta back to
  stable waits for the next stable version above the installed beta. Changing the channel forgets an
  update that was found but not downloaded. How electron-updater's GitHub provider resolves them
  (checked against electron-updater 6 / electron-builder 26 and the v0.2.0 release):
  - stable asks `github.com/<owner>/<repo>/releases/latest` (published, non-prerelease releases
    only) and reads that release's `latest.yml` / `latest-mac.yml` / `latest-linux.yml` /
    `latest-linux-arm64.yml`.
  - beta takes the newest entry of `releases.atom` (stable or prerelease), tries `beta*.yml` and
    falls back to `latest*.yml`. electron-builder's GitHub publisher only ever writes `latest*.yml`
    (it ignores `generateUpdatesFilesForAllChannels`, which oIDE therefore no longer sets), so the
    fallback is what beta users read, for betas and stable releases alike.
  - `releases.atom` lists a tag as soon as it exists, before its draft is published. Beta users who
    check in that window get "no update file for this platform" (`ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`)
    until finalize publishes the release, and a draft whose build failed (v0.2.0) keeps blocking beta
    checks that way until a newer release is published or the stuck tag is deleted. Stable is not
    affected. "No published versions on GitHub" (no release marked latest, or a repository with no
    tags at all) is shown as no newer version, not as an error.
  - Windows picks the per-arch installer (`oIDE-X-win-x64.exe` / `-arm64.exe`, matched on
    `process.arch`) from `latest.yml`, not the combined `oIDE-X-win.exe`.
- **Release feed (build time).** `electron-builder.yml` keeps `publish: null`, so a local or
  default build writes no `app-update.yml` and its updater is off ("This build has no release
  feed"). The release workflow's "Release feed" step picks the feed: the repository variables
  `OIDE_PUBLISH_OWNER` / `OIDE_PUBLISH_REPO` when set, otherwise the repository the workflow runs in
  (`frostlogic-ab/oIDE` for official builds; a fork publishes to and updates from itself). It builds
  main with them (`define` in `electron.vite.config.ts` → `buildPublishTarget()` in `updater.ts`)
  and passes `-c.publish.provider=github -c.publish.owner=… -c.publish.repo=…
  -c.publish.releaseType=draft` to electron-builder. The names are validated (`publishTarget()` in
  `packages/protocol/src/distribution.ts`); the marketplace index default is separate
  ([marketplace](marketplace.md#distribution-defaults)).
- **Telemetry endpoint:** official builds compile in the Umami host and website id from
  `packages/protocol/src/distribution.ts`; `OIDE_UMAMI_HOST` / `OIDE_UMAMI_WEBSITE_ID` at build time
  override them, and an empty value compiles telemetry out ([telemetry](telemetry.md#forks-and-builds)).
- **Off when:** no release feed was compiled in (above), development builds (`!app.isPackaged`), `OIDE_DISABLE_UPDATES=1`, builds without
  `resources/app-update.yml`, the Windows portable zip, Linux installs that are not an AppImage (`APPIMAGE` unset:
  deb/rpm users update through their package manager). The state is `disabled` with a reason.
  The Windows zip does carry `app-update.yml` (electron-builder packs it and the NSIS installer from
  the same `win-unpacked` folder), so the service also requires `Uninstall oIDE.exe` next to the
  exe, which only the NSIS installer writes; otherwise an update would install a second copy.
- **Telemetry.** Each finished check sends `update_checked` (`outcome`, `channel`), and each install
  `update_install_started` (`trigger` header / settings / quit, `channel`), when usage analytics are
  on ([telemetry](telemetry.md)).
- **Unsigned builds.**
  - Windows: NSIS updates install. Without signing, electron-updater has no `publisherName` to verify,
    so the download is checked only by the sha512 in `latest.yml` (fetched over HTTPS from GitHub);
    SmartScreen may warn when the new installer runs. With Azure Trusted Signing or a certificate,
    electron-builder writes `publisherName` into `app-update.yml` and updates are signature-checked.
  - macOS: Squirrel.Mac installs only Developer ID signed apps. The service asks `codesign -dv` for a
    `Developer ID Application` authority; without it `canInstall` is false and Settings shows
    "Open release page" instead of Download.
  - Linux AppImage: updates in place (no signature check beyond sha512); optional GPG `.asc` files on
    the release are for people verifying by hand.
- **Publishing.** Release CI uploads to a **draft** GitHub Release (created by release-please) and
  publishes it only after every platform's installers, update files and `SHA256SUMS` are attached;
  electron-updater cannot see drafts, so users never get a half-uploaded release. Prerelease versions
  are published as pre-releases (beta channel), the others as *latest*. `OIDE_RELEASE_KEEP_DRAFT=true`
  leaves them as drafts for a maintainer. Full flow: [release-pipeline](release-pipeline.md).
- Tests: `updater.test.ts` (mocked electron-updater: consent, channels, disabled cases, unsigned
  macOS, errors, background timer), `UpdatesSection.test.tsx`, store default in `settings.test.ts`.

## CI and release workflows

- `.github/workflows/ci.yml` (every PR: opened, new commits, reopened; and manual; not on a push, so a
  merge to main starts no CI run, its PR already passed). Node 24, pnpm from `packageManager`,
  `pnpm install --frozen-lockfile` in every job. What runs where:

  | Job | Pull request | Manual run |
  |---|---|---|
  | `changes` | classifies the PR's files (GitHub API) into code / docs site / docs only | everything counts as code |
  | `checks` (ubuntu) | `typecheck`, `lint` (skipped for docs-only PRs), `wiki:lint`, `licenses:check`, `docs:build` when `docs/site/**` changed | same, no docs build (`docs.yml` builds and deploys) |
  | `test` | Vitest on ubuntu, windows, macos (skipped for docs-only PRs), then the gate batches soak; 45 minutes at most (Windows takes 22 to 29, by the runner it gets) | same |
  | `e2e` | desktop and web server build (`build:web`) + Playwright on ubuntu under `xvfb-run`, in four parts side by side; the [web spec](web-mode.md#end-to-end-tests) uses the runner's own Chrome or Chromium | on ubuntu, windows and macos, in four parts each |
  | `CI ok` | the one check to require in branch protection: fails unless every job passed or was skipped (a failed, cancelled or abandoned job, e.g. a macOS job no runner picked up, is red) | same |

  Why: typecheck and lint give the same answer on every OS, so they run once. Unit tests stay on
  three OSes because path handling (worktrees, junctions, `PATHEXT`, macOS `/private/var`
  realpaths) is core to oIDE and breaks per OS: the first runs on GitHub (2026-11-26) failed 5 tests
  on Linux, 11 on macOS and 10 on Windows, all of which pass on a Windows dev machine. Windows and
  macOS e2e are the slowest jobs and run only in a manual run. "Docs only" means every changed file is under
  `docs/` or is a root `*.md`, except `docs/wiki/pages/telemetry.md` (read by
  `test/telemetry-docs.test.ts`). A new push to a PR cancels its older run and starts a new one; manual
  runs are never cancelled (one concurrency group per commit).
  A job of a manual run on main that GitHub gives no runner (hosted macOS arm64, now and then: after about 15
  minutes it ends `cancelled` or `abandoned` with no steps and the annotation "The job was not
  acquired by Runner of type hosted even after multiple attempts") is re-run on its own: when `CI ok`
  fails on main it dispatches `ci-rerun.yml` with its run id, and
  `tools/ci-rerun/rerun-no-runner.mjs` waits for the run to end, then re-runs the failed jobs when
  each of them went without a runner, or only one such job (and `CI ok`) when another job failed on
  its own, so a real failure is neither hidden nor retried. At most two automatic re-runs per run;
  pull requests are re-run by hand. (The dispatch, not `workflow_run`, which
  `test/security/round2-workflows.test.ts` forbids.)
  The e2e specs in one job take about 45 minutes (473 tests, 2026-12-28). At the old limit of 30 GitHub cut the job off, so the specs
  at the end of the alphabet never ran and hid a real fault. Playwright splits them by file (`--shard`), with about as many
  tests in each part. The slow Electron specs come first, so part 1 is the longest: about 19 minutes on ubuntu, worked out
  from the times of single tests. A job that GitHub cuts off prints no errors and uploads nothing, so Playwright stops
  itself before that: `globalTimeout` is 40 minutes (`playwright.config.ts`), the job's limit 45.
  Playwright output is uploaded on failure. `codeql.yml` (security-extended, no build) runs on PRs
  except docs-only ones, on every push to main (the baseline PR alerts are compared against, also
  never cancelled) and weekly.
- `release-please.yml` (hourly, and when the release PR merges): release-please keeps the release PR current; merging it
  creates a draft release + tag and calls `release.yml`. `pr-title.yml` checks that PR titles follow
  Conventional Commits. See [release-pipeline](release-pipeline.md).
- `release.yml` (`workflow_call` from release-please with a `tag`, or manual `workflow_dispatch` with
  an optional tag): a verify job checks out the tag and fails unless it equals `v` + the
  `apps/desktop/package.json` version, then typecheck, lint, test, licences. One build job per OS runs the
  [voice check](release-pipeline.md#the-voice-check) and the [packaged watcher check](#the-packaged-watcher-check), then
  `electron-builder --publish always` to the draft release (manual runs without a tag: `--publish
  never`, installers as workflow artifacts only). Signing is gated per secret (a step exposes
  only whether each is set): Windows Azure Trusted Signing (`AZURE_*` secrets + signing vars →
  `-c.win.azureSignOptions.*`) or `WIN_CSC_LINK`; macOS `CSC_LINK` + `MAC_SIGNING_IDENTITY` →
  `-c.mac.identity`, notarization with Apple ID or App Store Connect API key secrets; otherwise
  `identity: null` / `CSC_IDENTITY_AUTO_DISCOVERY=false` and a warning. A last job uploads
  `SHA256SUMS`, optional GPG signatures (`GPG_PRIVATE_KEY`), then publishes the release (pre-release
  for prerelease versions, *latest* otherwise).
  The header of the workflow lists every secret and variable.
- `nightly-real-cli.yml`: opt-in (repo variable `OIDE_NIGHTLY_REAL_CLI=true`), self-hosted runner
  labelled `oide-real-cli`, runs `test/conformance/real-cli.test.ts` with `OIDE_REAL_CLI=1` on the
  runner's existing sign-in. Off until Anthropic answers whether CI may use a maintainer's
  subscription ([open questions](open-questions.md) row 17).
- `cli-compat.yml` (weekly): a hosted job installs the latest CLI and records `--version` / `--help`
  with `tools/fake-claude/record.mjs` (allow-listed env, never reads credentials, sanitizes paths,
  names, ids, emails and token-like strings); `test/conformance/cli-compat.test.ts` (gated by
  `OIDE_COMPAT_DIR`) diffs them against `tools/fake-claude/fixtures` (detected flags, permission modes,
  `TESTED_CLI_RANGE`, every stream-json line through the real parser). Drift opens or comments on a
  `cli-compat` issue. An opt-in self-hosted `session` job (`OIDE_CLI_COMPAT_SESSION=true`) also records
  a scripted stream-json session.
- `codeql.yml` (javascript-typescript; push, PR, weekly), `.github/dependabot.yml` (npm and actions
  weekly, grouped; Electron majors ignored and done by hand), `docs.yml` (VitePress site to GitHub
  Pages; Pages source must be "GitHub Actions").
- Supply chain (security round 2, SEC-34): every `uses:` is pinned to a full commit SHA with a
  `# vN` comment (Dependabot's `github-actions` updates keep both current), release jobs restore no
  dependency cache, and no workflow uses `pull_request_target` or expands PR titles or branch names
  in a `run:` step. `test/security/round2-workflows.test.ts` fails when a new workflow breaks one of
  these rules. Unsigned Windows betas install updates without a publisher check (SEC-40): sign
  stable releases.

## Icon, licences and the docs site

- Icon: the Signal mark on a dark rounded tile ([docs/brand](../../brand/README.md)). Sources
  `apps/desktop/build/icon.svg` (48 px and up) and `icon-small.svg` (16-32 px: heavier ring, larger
  agent, tighter tile), both written by `node tools/brand/build-brand.mjs`. `pnpm icons`
  (`tools/icons/build-icons.mjs`, @resvg/resvg-js, build-time only) rasterises them to `icon.png` (1024),
  `icons/<n>x<n>.png` (Linux, `linux.icon: build/icons`), `icon.ico` and `icon.icns` (containers
  written by the script), using `icon-small.svg` for every entry up to 32 px. electron-builder picks
  them up from `build/`.
- Runtime icon (`apps/desktop/src/main/app-icon.ts`): unpackaged runs (`pnpm dev`, e2e) set
  `BrowserWindow({ icon })` to `build/icon.ico` (Windows) or `build/icons/512x512.png` (Linux) and
  `app.dock.setIcon(build/icon.png)` on macOS, so the taskbar/dock no longer shows Electron's icon.
  Packaged Windows/macOS use the exe/bundle icon; packaged Linux reads `<resources>/icon.png`
  (`linux.extraResources`). On Windows the installed app sets `app.setAppUserModelId('dev.oide.app')`
  (= `appId`, the AUMID the NSIS shortcuts carry) before ready; unpackaged runs use their own
  `dev.oide.app.dev` (`appUserModelId(packaged)`). Windows draws a window with an explicit
  AUMID with the icon of the Start Menu shortcut that carries that AUMID, not the window icon. Electron
  writes such a shortcut itself for toast notifications (`<exe ProductName>.lnk`, so `Electron.lnk` →
  `electron.exe` in dev, with no icon), which made the dev taskbar show Electron's logo. Unpackaged Windows
  runs therefore set `build/icon.ico` on every Start Menu shortcut that targets the running exe with our
  AUMID (`brandAppShortcuts`, at ready and again after 1, 3, 10 and 30 s, since Electron writes it off-thread). Electron's rewrite check ignores the icon, so
  it sticks. Packaged builds skip this: that shortcut targets `oide.exe`, which carries the oIDE icon.
- Blank taskbar icon in the installed app (fixed in 0.4.x): dev runs used to share `dev.oide.app`, so
  their `Electron.lnk` carried the installed app's AUMID with a worktree's `electron.exe` and
  `build/icon.ico`. Once that worktree was deleted, Windows could resolve the installed oIDE's taskbar
  button through the orphaned shortcut and drew a blank page. Dev runs now have their own AUMID, and
  packaged Windows runs release such shortcuts at ready (`releaseForeignShortcuts`): a shortcut with
  `dev.oide.app` whose target is not the running `oide.exe` is deleted when its target no longer exists,
  otherwise moved to `dev.oide.app.dev`. The installer's own shortcuts and other apps' are never touched.
  A taskbar pin made while the icon was blank may keep Windows' cached image until it is unpinned and
  pinned again.
- Notifications from "Electron" (same cause): Windows names a toast's sender after the Start Menu
  shortcut that carries its AUMID. With a dev `Electron.lnk` holding `dev.oide.app` next to the
  installer's `oIDE.lnk`, the installed app's notifications showed "Electron". The AUMID split and
  `releaseForeignShortcuts` above fix this too; unpackaged runs still show "Electron" on their own
  toasts, since Electron names that shortcut after `electron.exe`'s ProductName.
- Language servers ([ADR 0020](../../adr/0020-bundle-common-language-servers.md)): `pnpm dist` (and the
  release workflow's "Stage the bundled language servers" step) runs
  `packages/language-servers/stage.mjs`, which copies `@oide/language-servers`' dependencies and
  everything they need from the installed `node_modules` (pinned by the lockfile, no network) to
  `apps/desktop/release/language-servers`, pruning what never loads (other TypeScript entry points
  and translations, prettier plugins other than estree/yaml, source maps, `.d.ts` outside
  TypeScript's `lib.*.d.ts`): about 49 MB on disk. `extraResources` ships it as
  `resources/language-servers`, outside the asar so the user's Node.js can run it (the `runAsNode`
  fuse is off, so Electron itself cannot). The workspace root's TypeScript is 7 (no tsserver), so
  `.pnpmfile.cjs` gives `typescript-language-server` its own TypeScript 5.9 and `stage.mjs` stages
  that copy, nested under the server, and stops if it has no `lib/tsserver.js`
  ([ADR 0023](../../adr/0023-typescript-7-with-typescript-6-api-for-tools.md)).
  `packages/language-servers/smoke.mjs` starts each staged server and checks it answers (TypeScript
  reports exactly the expected type error on a document that needs its standard library, HTML
  completes inside `<script>`).
- Licences: `pnpm licenses:notices` (`tools/licenses/notices.mjs`) writes `THIRD_PARTY_NOTICES.md` for
  everything a packaged build ships (desktop `dependencies`, the bundled language servers, libraries
  bundled into `out/`, Electron);
  `pnpm licenses:check` fails on a licence outside the MIT-compatible allow-list or a stale file.
  The notices also credit Kokoro-82M and `kokoro-js` for the bundled voice samples ([video-voices](video-voices.md)).
  `LICENSE` and `THIRD_PARTY_NOTICES.md` are copied to `resources/` (`extraResources`). As of
  2026-11-25: 368 shipped packages, all MIT-compatible (dompurify is dual MPL-2.0 OR Apache-2.0, used
  under Apache-2.0). Build-only MPL tools (@resvg/resvg-js, lightningcss) do not ship.
  The file must come out byte-identical on every OS, since the check runs in each release build.
  Per-platform prebuilds (`<parent>-<platform>`) and other optional dependencies that `pnpm-lock.yaml`
  restricts by `os`/`cpu`/`libc` (e.g. `fsevents` under chokidar, macOS only) are listed by name from
  the lockfile, never from what this machine installed; their licence is checked where installed.
- Fonts (`tools/licenses/fonts.mjs`, section "Bundled fonts" of the notices): 12 families. Excalidraw's
  folders (Assistant, Cascadia Code, Excalifont, Lilita One, Nunito, Virgil, Xiaolai SC: OFL-1.1; Comic
  Shanns: MIT; Liberation Sans 1.05: GPL-2.0 with the font exception, shipped unmodified as a separate
  file, with the Red Hat licence and GPL text reproduced), Inter and JetBrains Mono (`@fontsource`,
  OFL-1.1) and Monaco's Codicons (CC-BY-4.0). Licences are verified against the shipped files' name
  tables (a small WOFF2 reader) and upstream licence files; texts the packages lack are kept in
  `tools/licenses/texts/` (OFL, GPL-2.0, Liberation, Excalidraw's MIT, whose npm package has no
  LICENSE). The check fails for an Excalidraw font folder without a record, an embedded licence that
  disagrees, a non-MIT-compatible licence without a recorded reason, and, when `out/renderer` exists,
  any built font file that matches no record. `release.yml` runs it again after `Build app` for that
  reason. Test: `tools/licenses/test/fonts.test.ts`.
- Docs site: VitePress 2 (alpha, matches the repo's vite 8) in `docs/site/`, `pnpm docs:dev` /
  `pnpm docs:build`, base `/` for the custom domain `getoide.com`. Holds the user guide, the extension
  author guide, the security model and the FAQ; it links here for internals. Home page and theme:
  [docs-site](docs-site.md).
## Local commands

```
pnpm --filter @oide/desktop build      # out/
pnpm --filter @oide/desktop preview    # run the built app
pnpm --filter @oide/desktop e2e        # build + Playwright smoke
pnpm --filter @oide/desktop dist       # build + installers for this OS (unsigned, no publish)
pnpm --filter @oide/desktop exec electron-builder --config electron-builder.yml --dir   # unpacked app only
node tools/watcher-check/packaged.mjs apps/desktop/release/<version>   # can the packaged app watch files?
```
