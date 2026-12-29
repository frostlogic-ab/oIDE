# Release pipeline

How a merged pull request becomes a published oIDE release with installers for every platform.
Nobody tags, bumps versions or edits `CHANGELOG.md` by hand. Repository:
[frostlogic-ab/oIDE](https://github.com/frostlogic-ab/oIDE); downloads:
[GitHub Releases](https://github.com/frostlogic-ab/oIDE/releases). Installer targets, signing and
auto-update: [packaging](packaging.md).

## The flow

```
 PR (Conventional Commit title)            .github/workflows/pr-title.yml checks the title
        │ squash-merge
        ▼
 main ──► release-please.yml ──► opens / updates the release PR  "chore: release X.Y.Z"
                                  (package.json + apps/desktop/package.json version, CHANGELOG.md)
        │ maintainer merges the release PR
        ▼
 main ──► release-please.yml ──► DRAFT GitHub Release vX.Y.Z + tag vX.Y.Z
                              └─► calls release.yml with tag vX.Y.Z
                                   verify    tag == app version; typecheck, lint, test, licences
                                   build     Windows, macOS, Linux in parallel; the built app
                                             speaks a line (voice check); electron-builder
                                             uploads installers + latest*.yml to the draft
                                   finalize  SHA256SUMS (+ GPG .asc), check the update feed,
                                             then publish the release
```

1. **Merge pull requests.** Every PR is squash-merged into `main`; its title becomes the commit
   message, so it must follow [Conventional Commits](https://www.conventionalcommits.org/) (below).
   Work that lands without one needs them [in its commits](#commits-that-land-without-a-pull-request).
2. **release-please opens a release PR.** Every hour (and when run by hand),
   [release-please](https://github.com/googleapis/release-please) (`release-please.yml`) reads the
   commits since the last release. If any of them is releasable (`feat`, `fix`, `perf`, `security`,
   `deps`, `revert` or a breaking change), it opens or updates one PR titled `chore: release X.Y.Z`.
   That PR bumps `version` in the root `package.json` and `apps/desktop/package.json` (the version
   electron-builder ships and the updater compares), updates `.release-please-manifest.json` and adds
   a section to `CHANGELOG.md`. Later runs update the same PR, so it shows what the next
   release would contain, at most about an hour behind `main`. It does not run on every push: it asks the
   GitHub API for the files of each commit since the last release, one request per commit (up to 1500 a
   run, below), and many merges an hour used up the hourly quota all workflows of the repository share
   (2026-12-28; CodeQL failed with it). **Run the workflow by hand before merging the release PR**
   when `main` moved since its last update: commits merged after it still ship, but get no changelog line, in this
   release or the next.
   It looks at most `commit-search-depth` commits back (1500 in `release-please-config.json`; the default is 500).
   Past that the oldest changes silently leave the release PR: 1.15.0 lost 16 lines at 586 commits (2026-12-28). The
   sign in the run's log is "Expected 1 commits, only found 0". Release before then, or raise the number and the job's
   `timeout-minutes` with it (500 commits take under 3 minutes).
3. **Merge the release PR to ship.** That push changes `.release-please-manifest.json`, which starts
   the workflow at once; release-please then creates a **draft** GitHub Release `vX.Y.Z`
   with the changelog section as its notes, and the tag `vX.Y.Z` on the merge commit
   (`force-tag-creation`, because GitHub does not create tags for drafts and release-please needs
   the tag to find the previous release). In the same run the `release` job calls `release.yml`:
   - **verify** checks out the tag, fails unless the tag is `v` + `apps/desktop/package.json`
     version, and runs typecheck, lint, test and the licence check.
   - **build** runs on `ubuntu-latest`, `windows-latest` and `macos-latest`. Right after the app is built, the
     voice check (below) must pass on each of them, and before anything is uploaded the
     [packaged watcher check](packaging.md#the-packaged-watcher-check) too. electron-builder
     (`--publish always`, `releaseType=draft`) finds the draft release by its tag and uploads the
     installers (Windows NSIS + zip, macOS dmg + zip, Linux AppImage + deb + rpm, x64 and arm64) and
     the update files. Signing per platform only when its secrets exist ([packaging](packaging.md)).
   - **finalize** uploads a version-free copy of every installer (`oIDE-<os>-<x64|arm64>.<ext>`,
     e.g. `oIDE-mac-arm64.dmg`, `oIDE-linux-x64.deb`) so the site's download buttons can link to
     `/releases/latest/download/<name>`, adds `SHA256SUMS` over both names (and detached GPG
     signatures when `GPG_PRIVATE_KEY` is set; each file is tried up to three times, because GitHub's upload endpoint
     sometimes stalls, as it did for v1.12.0 with an HTTP 408), checks the update feed with
     `tools/release-feed/verify-feed.mjs` (every platform's `latest*.yml` is attached, has the
     release's version, names only attached files of the right size, and offers the Windows x64/arm64
     installers, both macOS zips and both AppImages), then **publishes** the release: marked *latest*
     for a plain version, *pre-release* for a version like `0.3.0-beta.1`.

Until finalize, the release is a draft: electron-updater and the site's download buttons
(`/releases/latest/download/…`) cannot see it, so no user ever gets a release with missing files. If any
platform fails, the release stays a draft. When the failure was outside the code (a runner hiccup,
an expired secret), fix that and use **Re-run failed jobs**. When it was in the code at the tag,
re-running cannot help (every job checks out the tag): merge the fix and ship the next release.
The stuck draft and its tag can then be deleted by a maintainer. Until then the tag is in the
releases feed, so beta-channel checks report "no update file for this platform" (stable checks are
unaffected).

v0.2.0 was the first case: its macOS build failed `pnpm licenses:check` because chokidar's optional
`fsevents` (macOS only) made `THIRD_PARTY_NOTICES.md` differ on macOS, so finalize never ran and the
release stayed a draft without macOS files. `tools/licenses/notices.mjs` now lists platform-only
optional dependencies by name from `pnpm-lock.yaml`, the same on every OS ([packaging](packaging.md), Licences).

### The voice check

Release 1.10.0 shipped a Kokoro voice that failed every line: the only test with the real engine was skipped, and it
ran in plain Node, where the bug does not appear. So before packaging, each build job runs
`node tools/voice-check/run.mjs` (under `xvfb-run -a` on Linux). It downloads the Kokoro files (155 MB) with the app's
own `TtsModelStore`, checks each against the size and SHA-256 in `KOKORO_MODEL` (`packages/protocol/src/voice-out.ts`,
the only list; the workflow holds no copy), and runs `apps/desktop/e2e/voice-engine.spec.ts` against the built app
([voice-out](voice-out.md#tests)). The step fails, and nothing is packaged for that OS, when a file does not match, when
the spec fails (no retries), and when the spec was skipped or ran no test (read from Playwright's JSON report, since
Playwright itself exits 0 on a skip).

The download needs Hugging Face: if it is down, use **Re-run failed jobs** later. Locally, after
`pnpm --filter @oide/desktop build`, run the same command; `--dir <folder>` keeps the model for the next run.

### Checking a release's update feed by hand

```
gh release download vX.Y.Z --pattern 'latest*.yml' --dir feed --repo frostlogic-ab/oIDE
gh release view vX.Y.Z --json assets --jq '[.assets[] | {name, size}]' --repo frostlogic-ab/oIDE > assets.json
node tools/release-feed/verify-feed.mjs --version X.Y.Z --feed feed --assets assets.json
```

This works on drafts too (with a token that can see them). Installed apps only see the release
once it is published and, for stable, marked latest.

## Versions

| Commit on main | Before 1.0 | From 1.0 (now) |
| --- | --- | --- |
| `fix: …`, `perf: …`, `security: …`, `deps: …` | patch (0.2.0 → 0.2.1) | patch |
| `feat: …` | minor (0.2.0 → 0.3.0) | minor |
| `feat!: …` or a `BREAKING CHANGE:` footer | minor (`bump-minor-pre-major`) | major |
| `docs`, `chore`, `ci`, `test`, `refactor`, `build`, `style` | no release (hidden in the changelog) | no release |

- Force a version with a `Release-As: 1.0.0` line in the body of a commit on `main` (for example in
  the squash-merge message). 1.0.0 was forced this way (the "prepare the 1.0.0 release" PR,
  2026-12-02); `bump-minor-pre-major` stays in the config but no longer applies. Use it for betas: `Release-As: 0.3.0-beta.1` gives a
  pre-release on the beta update channel ([packaging](packaging.md#auto-update-m7)).
  The next normal release after a beta needs `Release-As` too (e.g. `0.3.0`), otherwise the default
  strategy bumps past it.
- Changelog sections (`release-please-config.json` → `changelog-sections`): Added (`feat`), Fixed
  (`fix`), Performance, Security, Reverted, Dependencies. Breaking changes get their own section.
- The manifest started at `0.1.0` (the internal build). The hand-written notes for the work after
  0.1.0 stay in `CHANGELOG.md` under "0.1.x" below the first automated entry.

## Writing pull request titles

`type(optional scope): summary`, lower-case type, imperative summary. `pr-title.yml` rejects
anything else (it reads the title through the API into a shell variable; nothing from the PR is
expanded into the script, see SEC-34 in [packaging](packaging.md#ci-and-release-workflows)).

```
feat(wall): filter tiles by status
fix: keep uncommitted worktree changes on local merge
feat!: drop the legacy .oide/config.json format
docs: describe the release pipeline
chore(deps): bump electron to 45.5
```

### Commits that land without a pull request

Most work in this repository lands without a pull request: How work lands is Merge into main
([verification](verification.md)), and Review › Merge does the same by hand. The branch is merged with its own commits,
and release-please reads those. It skips every subject that does not follow the convention, oIDE's
`Merge oide/<branch> (<title>)` among them, so a branch without a `feat`, `fix`, `perf`, … commit gets no changelog line
and bumps no version. Nothing checks this: `pr-title.yml` only sees pull requests.

So agents are told the rule. oIDE says it to every builder of a project that uses Conventional Commits
(`conventionalCommits`, [agent-supervisor](agent-supervisor.md)), and `CLAUDE.md` says it for this repository. From
2026-12-14 to 2026-12-28 nothing did: 1.15.0 merged 113 branches and 15 of them got a changelog line.

To add lines that are missing before a release, land one commit whose message ends with them, each a Conventional
Commit message in a paragraph of its own: release-please makes an entry of each. It does not split off `security` and
`deps`: write those as `fix`. `BEGIN_COMMIT_OVERRIDE` in a pull request's body works only for squash-merged ones.

## Files

| File | Role |
| --- | --- |
| `release-please-config.json` | Root package `.`, `release-type: node`, `draft` + `force-tag-creation`, `bump-minor-pre-major`, `commit-search-depth`, changelog sections, `extra-files` → `apps/desktop/package.json` `$.version` |
| `.release-please-manifest.json` | Last released version (release-please updates it in the release PR) |
| `.github/workflows/release-please.yml` | Hourly, by hand, and on a push to `main` that changes the manifest, the config or this workflow: release PR or draft release; calls `release.yml` when a release was created |
| `.github/workflows/release.yml` | Reusable (`workflow_call` with `tag`) and manual (`workflow_dispatch`): verify, build per OS, finalize and publish |
| `.github/workflows/pr-title.yml` | Conventional Commit check on PR titles |
| `CHANGELOG.md` | Written by release-please; do not edit by hand. Bundled into each build and shown in What's new after an update ([whats-new](whats-new.md)) |

`release.yml` has no `push: tags` trigger: release-please calls it directly. A tag created with
`GITHUB_TOKEN` would not start a workflow anyway, and one created with a personal token would start
a second build racing the first.

## One-time repository setup

1. **Settings › General › Pull Requests:** allow squash merging with "Default to pull request
   title" (optionally turn off merge commits and rebase merging).
2. **Settings › Actions › General › Workflow permissions:** tick "Allow GitHub Actions to create and
   approve pull requests" (release-please opens the release PR).
3. **Optional `RELEASE_PLEASE_TOKEN` secret.** PRs opened with the default `GITHUB_TOKEN` do not
   trigger other workflows, so the release PR shows no CI or PR-title checks. If branch protection
   requires checks, add a fine-grained token or GitHub App token with Contents, Pull requests and
   Issues read/write; the workflow uses it when present. (The release build re-runs every check
   before anything is published either way.)
4. **Branch protection on `main`** (recommended): require the `CI ok` and `Conventional Commit title`
   checks (`CI ok` aggregates every CI job, so skipped jobs on docs-only PRs do not block).
5. **Pages:** Settings › Pages › Source "GitHub Actions" for the docs site
   (`docs.yml`, custom domain `https://getoide.com/`, base `/`, [docs-site](docs-site.md)).
6. **Signing (optional):** the secrets and variables listed in the header of `release.yml`.

Repository variables the release reads (all optional):

| Variable | Default | Effect |
| --- | --- | --- |
| `OIDE_PUBLISH_OWNER` / `OIDE_PUBLISH_REPO` | the repository running the workflow (`frostlogic-ab` / `oIDE`) | Release feed compiled into the app (updater) and the upload target |
| `OIDE_RELEASE_KEEP_DRAFT` | unset | `true` leaves finished releases as drafts for a maintainer to publish by hand |

## Manual runs and recovery

- **A build failed:** the release is still a draft. Fix the cause on `main` if needed, then
  **Re-run failed jobs** (same tag), or run **Actions › Release › Run workflow** with the tag.
- **Rebuild a published release:** turn it back into a draft in GitHub Releases first
  (electron-builder does not upload into a published release), then run the Release workflow with
  the tag.
- **Try the installers without releasing:** run the Release workflow with an empty tag; the
  installers are attached to the run as artifacts (14 days) and nothing is published.
- **Local build:** `pnpm --filter @oide/desktop dist` (unsigned, no publish), see
  [packaging](packaging.md#local-commands).
