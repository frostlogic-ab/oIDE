# File associations and files opened from outside

oIDE can be the editor the operating system opens JavaScript, TypeScript, HTML, CSS and Markdown
files with, and it opens any file it is handed, inside a project or not. Decision:
[ADR 0023](../../adr/0023-file-associations-and-loose-files.md).

## Which types

`apps/desktop/src/main/file-associations.ts` (`FILE_ASSOCIATIONS`) is the list:

| Type | Extensions | Windows ProgID | Linux MimeType |
| --- | --- | --- | --- |
| JavaScript | `.js` `.mjs` `.cjs` `.jsx` | `oIDE.javascript` | `text/javascript` |
| TypeScript | `.ts` `.mts` `.cts` `.tsx` | `oIDE.typescript` | `application/x-typescript` |
| HTML | `.html` `.htm` | `oIDE.html` | `text/html` |
| CSS | `.css` | `oIDE.css` | `text/css` |
| Markdown | `.md` `.markdown` | `oIDE.markdown` | `text/markdown` |

`file-associations.test.ts` fails when `electron-builder.yml` or `build/installer.nsh` drift from it.

## Windows: the installer option

The assisted NSIS installer (`build/installer.nsh`, `nsis.include` in
[packaging](packaging.md)) adds a **Default editor** page after the folder page:

- Always (ticked or not): oIDE is listed under **Open with** for every extension above
  (`.ext\OpenWithProgids`, `Applications\oide.exe\SupportedTypes`) and appears under **Settings › Apps ›
  Default apps** (`Software\oIDE\Capabilities` + `RegisteredApplications`). Each type gets a ProgID
  with oIDE's icon and `"oide.exe" "%1"` as its open command.
- **Make oIDE the default editor for .js, .ts, .html, .css and .md files** (off by default): sets each
  extension's default ProgID to oIDE's, after saving the one it replaces in `.ext` › `oIDE.Previous`.
  Windows keeps a user's own pick for an extension (`UserChoice`, protected: no installer may write
  it) above that default, so after an interactive install in which the box was just ticked the installer opens
  **Settings › Default apps** on oIDE (`ms-settings:defaultapps?registeredAppUser=oIDE`, or
  `registeredAppMachine` for an all-users install) for the user to confirm.
- Unticking it on a later install, or uninstalling oIDE, puts `oIDE.Previous` back where the default
  is still oIDE's, and uninstalling removes every key above.
- The choice is kept in `HKCU\Software\oIDE` › `DefaultEditor`. Silent updates (electron-updater runs
  the installer with `/S`) skip the page and keep it; the uninstall step of an update leaves the
  associations alone. A silent first install takes `--default-editor` to tick the box.
- Keys go to the install mode's hive (`SHELL_CONTEXT`: HKCU for "Only for me", HKLM for all users).
  Moving an install from "Only for me" to all users removes the per-user keys first: the per-user
  uninstall step runs as an update and keeps them, and HKCU would win over HKLM.
- `--default-editor` must be the bare switch (NSIS `GetOptions` matches a prefix, so
  `--default-editor=0` is ignored); it may come before or after `/S` and `/D=…`.

electron-builder's own `fileAssociations` is not used on Windows: it always makes the app the default,
with no way to decline.

## macOS and Linux

There is no installer step to ask in, so oIDE registers as an editor that does not take a type over:

- macOS: `mac.fileAssociations` with `rank: Alternate`, `role: Editor` (CFBundleDocumentTypes). oIDE
  shows in Finder's **Open With**; **Get Info › Open with › Change All…** makes it the default.
- Linux: the same list (YAML anchor) becomes the desktop entry's `MimeType=`. Make oIDE the default in
  the desktop's default-apps settings or with `xdg-mime default oide.desktop text/markdown`.

## How a file reaches the window

`apps/desktop/src/main/index.ts` collects files from three places: the launch's own command line
(a double-click starts `oide.exe "<file>"`; Linux desktop entries pass `file://` URLs, which become
paths, other URLs are dropped), the command line of a second launch while oIDE runs
(`second-instance`; with files it opens them in the window used last instead of a new window), and
macOS `open-file` (Finder, a drop on the Dock icon). `filesFromArgv` skips switches and, in a dev run,
the app's own folder. Until the services exist they wait in `earlyFiles`.

`services/open-files.ts` (`OpenFiles`) resolves each path (at most 20 per launch):

- Not a regular file (a folder, missing), a relative path, a duplicate, or on Windows a UNC path
  (SEC-39: never connect to a share) is skipped.
- Inside a project or an agent worktree (`checkoutOf`, worktrees first, roots compared as stored and
  as real paths, so a project opened through a symlink, junction or `subst` drive matches):
  `{ root, path }` of that checkout. Files under `.git` (git's `COMMIT_EDITMSG`) never open as a
  checkout path: they open alone.
- Anywhere else: the file's real path is added to `ctx.roots` as a **`file` root** and the request is
  `{ root: <folder>, path: <name>, external: true }`.

Requests wait in a queue (at most 100). Main sends `files.openRequested { count }` to the active
window and brings it forward; the window takes them with `files.takeOpenRequests` (also once at start,
`connectOpenFiles` in `filesStore.ts`), which empties the queue. **Files › Open file…** (command bar,
and the Files empty state's "Open a file…") calls `files.openDialog`: the native multi-file picker
(associated types first, then All files), resolved the same way and returned directly.

## Loose files in Files

The renderer queues the requests (`useFiles.outside`) and switches to [Files](screen-files.md):

- A project file opens like a quick-open result: its project and checkout open, the tab opens, the tree
  reveals it. It waits in the queue until this window knows its project or worktree; once projects and
  agents have loaded and it still has no place, a toast says so and it is dropped. Handled requests
  leave the queue by identity (`doneOutside`), so requests queued meanwhile are kept.
- A loose file opens a tab with `external: true` and `projectId: ''`. Its tooltip is the full path; its
  dim hint (when names clash) is the folder. It reads and saves like any tab. It has no tree, git
  colours or changes view, history, editing agents, Mentioned in, language server (they run for trusted
  projects) or package.json upgrade hints; the activity column says so. "Ask an agent about this" and
  relative Markdown links explain that the folder must be opened as a project first.
- Loose tabs are not added to the recent files (quick open searches projects only).

## Security

A `file` root matches **only that exact file** (`AllowedRoots.resolve`: the candidate's real path
equals the real path stored when it was opened, which is never resolved again, so a file later
swapped for a symlink leads nowhere else), never a path under it, its folder or a neighbour. Only
`files.read`, `files.write`, `files.readImage`, `files.writeImage` with `overwrite` (the image tools
replacing it in place; saving a new file beside it is refused) and `shell.revealPath` (which takes any
root) accept it: `files.tree`,
create, rename, copy, delete, search, changes and history refuse it (`forbidden_path`). A loose file is
added only by main, from the OS or the native picker; no renderer command can add one. File roots last
until oIDE quits. The `.git` refusal of `files.*` is measured from the registered checkout root, so a
renderer naming `<project>/.git` as the root is refused too. See [security](security.md#path-guards).

## Telemetry

`files_opened_from_outside { source: shell | dialog, kind, in_project }`, one per opened file, from
main ([telemetry](telemetry.md)). Never the path, the name or the content.

## Tests

`main/file-associations.test.ts` (the three lists agree, the default is off, updates keep it),
`main/services/open-files.test.ts` (argv parsing with `file://` URLs, project / worktree / loose
resolution, a project opened through a link, `.git` files, skips, exact-file roots, the queue),
`test/integration/open-files.test.ts` (IPC: take, read and write a loose file, every other path in its
folder refused, `.git` as a root refused, a git file opened alone, Open file…), `Files.test.tsx` (loose
and project files from the queue, an unknown checkout dropped with a toast, Open a file…).

The installer script was checked by building a real NSIS installer and uninstaller with
electron-builder (`-WX`, warnings are errors); the page itself is checked by hand on Windows.
