# What's new after an update

After oIDE updates, the first window shows a dismissable **What's new in oIDE x.y.z** dialog with the
changelog of every version since the one the user ran before. Closing it in any way (Got it, ×, Esc,
the scrim, Full changelog) records the version, so it never comes back for that version.
Related: [packaging](packaging.md) (auto-update), [release-pipeline](release-pipeline.md) (where the
changelog comes from), [telemetry](telemetry.md) (`whats_new_closed`).

## Where the notes come from

- `CHANGELOG.md` at the repository root is written by release-please in the release PR, in the same
  commit as the version bump, so the commit a release is built from always holds its own section.
- The build bundles it: `electron.vite.config.ts` (main) and `vite.server.config.ts` (web mode) read
  the file and `define` it as `__OIDE_CHANGELOG__`. No network call: the notes shown are the ones the
  running build was made with.
- `apps/desktop/src/main/services/whats-new.ts` parses it: one entry per release-please version
  heading (`## [x.y.z]` with its compare link and date; headings that are not a version, like
  `## 0.1.x`, are skipped), with the commit-hash links after each line removed and PR links kept.
  The repository URL from the compare links gives the **Full changelog** link
  (`<repo>/blob/main/CHANGELOG.md`).

## When it shows

`WhatsNewService` runs once per start, before any window asks, and keeps the last version in the
`ui_state` table (`whats-new.last-version`). [First-run setup](setup.md) reads that key just before, to know a new profile:

| Situation | Result |
| --- | --- |
| No last version, profile never used (no projects, privacy question never shown) | Fresh install: record the version, show nothing |
| No last version, profile used before (a profile from before this feature) | Show the running version's notes only |
| Last version older than the running one | Show every version in `(last, running]`, newest first, at most 20 (`truncated` says more were left out) |
| Same version, or a downgrade | Nothing (a downgrade records the running version) |
| The changelog has no section for those versions (dev builds, forks) | Nothing; the version is recorded |

The version is recorded only when the dialog is closed (`app.whatsNewSeen`), so quitting or crashing
before then shows it again next start. Every window of the same run gets the same answer until it
is closed in one of them.

## Renderer

`apps/desktop/src/renderer/src/components/WhatsNew.tsx`, mounted in `App.tsx` next to the
first-run privacy question. It asks `app.whatsNew` once settings are loaded, 400 ms after the privacy
question would appear; if that question is showing (`telemetry.status().showPrompt`), What's new waits
for the next start instead of stacking a second modal. Over [first-run setup](setup.md) it waits until the person leaves that screen. The Markdown is rendered with
`lib/markdown.ts` (DOMPurify); links open in the system browser through `shell.openExternal` (main's
allow-list). One version: no per-version headings; several: a heading with the version and date each.

## IPC

- `app.whatsNew` → `WhatsNew | null` (`packages/protocol/src/updates.ts`).
- `app.whatsNewSeen { via: 'button' | 'dismissed' | 'changelog' }` → records the running version and
  sends `whats_new_closed` (opt-in telemetry: `via` and a count bucket of versions shown).

## Tests

`whats-new.test.ts` (parser, version order, every row of the table above, and the repository's own
`CHANGELOG.md` parses) and `WhatsNew.test.tsx` (dialog, sanitising, Got it / Esc / links / Full
changelog, the privacy-question deferral). E2E starts on a fresh profile, so the dialog never shows there.
