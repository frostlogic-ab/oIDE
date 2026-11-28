# ADR 0023: Optional default editor on install, and single-file roots for loose files

- Status: accepted
- Date: 2026-11-28
- Departs from: the build brief, which has the Files screen open files of projects and agent
  worktrees only, and lets the renderer name paths only inside project, worktree or artifact folders

## Context
People want to double-click a `.ts` or `.md` file in their file manager and edit it in oIDE, including
files that are in no project (a note in Downloads, a config in their home folder). Two things stood in
the way: oIDE did not register for any file type, and every renderer path had to sit inside a known
folder.

## Decision
- Windows: the installer always lists oIDE under Open with for JavaScript, TypeScript, HTML, CSS and
  Markdown files, and makes it their default app only when the user ticks a box on a "Default editor"
  page (off by default). The choice survives silent updates; unticking it or uninstalling restores the
  previous default. We write the NSIS script ourselves (`build/installer.nsh`) because electron-builder's
  `fileAssociations` always takes the defaults on Windows.
- macOS and Linux: registered as an alternate editor (`rank: Alternate`, desktop `MimeType=`); the user
  makes it the default in Finder or their desktop settings. Neither has an install step to ask in.
- A file opened from outside the app (or with Files › Open file…) that is in no project becomes a
  **`file` root**: `AllowedRoots` matches that exact file and nothing under or beside it, and only
  `files.read` / `files.write` (and `shell.revealPath`) accept it. Only main adds one, from the OS
  command line, macOS `open-file` or the native picker. We do not register the file's folder: that would
  hand the renderer every neighbour (SSH keys next to a downloaded script, say).
- Loose files get no tree, git, history, agents or language server: those all need a project (and
  trust, for language servers). The UI says to open the folder as a project for them.

## Consequences
- Double-clicking an associated file while oIDE runs opens it in the window used last instead of a new
  window; a file inside a project opens in that project.
- Windows keeps the user's own pick per extension (UserChoice) above any installer's default; no
  installer can set it, so the installer opens Settings › Default apps on oIDE for the user to confirm.
- File roots are never removed while oIDE runs (a closed tab can be reopened); they are gone on quit.
- `files_opened_from_outside` (source, kind, in project) tells us whether the feature is used.
