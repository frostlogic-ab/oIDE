# Screen: Files

Design: [../raw/design/Files.dc.html](../raw/design/Files.dc.html). Route `files { root?, path?, line? }`.
Code: `apps/desktop/src/renderer/src/screens/Files/`. Shares the git store with
[Source control](screen-source-control.md); Monaco setup is shared with [Review](screen-review.md).

## Layout

- Header: title, the command-bar trigger ("Search files, run a command, or jump to a session",
  opens Ctrl/Cmd+K quick open, see [Quick open](#quick-open)) + shared scope switcher; on the right a "Search" button (`aria-pressed`, Ctrl/Cmd+Shift+F
  hint) that toggles the Search panel, and a "Terminal" button (`aria-pressed`, Ctrl+` on every
  platform, keymap action `files.terminal`) that shows or hides the terminal panel.
- Left (270px, "File tree", `TreePanel.tsx`): a toolbar ("FILES" label; 28px icon buttons Search in
  files, Run a script (only when scripts were found, see [Run scripts](#run-scripts-and-terminals)),
  Reveal active file, Expand loaded folders, an "Expand to depth" 1/2/3 menu, Collapse all
  folders; they act on every open tree), then per project in scope a header row (expand toggle, name,
  number of agent worktrees, a 96px branch / worktree `<select>`: main + each worktree's short
  branch, and with All projects a "Folder actions for <project>" menu: Collapse all, Expand loaded
  folders, Expand to depth 1/2/3, Reveal active file, Open terminal here) and a `role="tree"`. With All projects the
  first project starts open; with one project in scope its tree is always open. Legend box at the
  bottom; its × ("Close the legend") hides it for good (`settings.update({ ui: { filesLegendHidden: true } })`,
  hidden at once, a toast if saving fails) and the tree takes the room. When Search is open the column is the 300px Search panel instead.
- Middle: open-file tabs (`role="tablist"`, accent top border, close ×, ● when unsaved; the tab bar
  holds the file names only), the agent banner, the editor, the file status bar, and under it the
  terminal panel when shown (`TerminalDock.tsx`).
- File status bar (`<footer aria-label="File status">`, 32px, chrome, under the editor while a file is
  open): on the left a "Changes view" File / Unified / Split toggle for a changed file and a
  "Markdown view" Preview / Edit toggle for a Markdown file; on the right the language-server status and problem counts, Read only, "Ln, Col ·
  Language", "vs last commit" / "vs base branch", and Save when unsaved with Auto save off ("Saving…"
  while Auto save writes; Save comes back when an auto save failed). Anything else about the open
  file belongs here too, never in the tab bar.
- Tab labels (`tabLabels.ts`): a tab shows only the file name; its tooltip is the full absolute path.
  When several open tabs share a name, each gets a dim hint after it, as in VS Code: the project
  (`·checkout` when not main) if they sit in different places, and the shortest trailing part of the
  folder that tells them apart (`…/web/src`, `/` for the root).
- Preview tab (as in VS Code): a single click on a file in the tree (or Space on its row) or a
  search result opens it in the preview tab, whose name is italic (`FileTab.preview`, ", preview"
  for screen readers, "double-click to keep it open" in its tooltip). The next file opened that way
  replaces it in place (its Markdown and changes view choices go with it). The tab stays open once
  the file is edited (`setDirty` pins it; for an image, opening Edit image), on a double click of
  the tab, the tree row or the search result, with Keep open in the tab menu, when you Go to
  definition from it, or when the file is opened any other way (Enter on the row, quick open, a
  link, a new file): `useFiles.openFile(…, { preview })` and `useFiles.pinTab`.
  At most one tab is a preview; tabs are not kept across launches.
- Tab menu: right-click a tab (or Menu key / Shift+F10 on it) for Keep open (preview tab only), Close, Close all to the right
  (disabled on the last tab) and Close all. Middle click closes a tab. With Auto save on, closing first
  writes the tabs' pending saves (`flushPendingSaves`); closing tabs that still have unsaved changes
  asks once in the in-app [unsaved changes dialog](#closing-tabs-with-unsaved-changes); `useFiles.closeTabs` keeps the active tab if it stays, else
  picks the kept tab nearest its place (Close all to the right makes the clicked tab active).
- Right ("File activity"): Problems (the open file's diagnostics, when it has any), This file's history,
  Mentioned in, the language-servers note.

## On a phone

The rules are in [phone](phone.md). One part shows at a time, all of them mounted (`part` in `index.tsx`):

- **The tree or the search** comes first (`ResizableAside`'s `part`). The tree stays mounted behind the search, with a name that is
  being typed in it.
- **The editor** takes the place when a file is opened, whoever opens it: `useFiles.opened` counts every opened file, also the one
  that is open already. A new or shown terminal does the same, because the terminal panel is under the editor. **‹ Files** (or
  **‹ Search**) in the tab bar leads back, and so does the browser's Back (`useBackStep`), which then closes the search. With the
  last tab and the terminal closed the tree shows by itself.
- Hidden, `<main>` is `visibility: hidden`, see-through and `inert`: the editor's box and parts of Monaco set their own visibility
  and would lie over the tree, and take its taps.
- **File activity** (history, problems, mentions) is a sheet, opened by the clock button at the end of the tab bar, which shows the
  number of problems. A tap on a problem closes it and shows the line, without opening the keyboard.
- **The place in the tree** is kept in `TreePanel.tsx` (`phonePlace`), also over a visit to another screen. A file to reveal
  (`revealTarget`) waits until the tree shows.

The tree by touch, and in a phone's window:

- Rows and project headers are 44px (`FINGER_H`). The toolbar has Search, Run, Reveal and one "…" with the expand and collapse
  actions. Every project has its folder menu, also when it is the only one in scope, with **New file** and **New folder**, which
  make the entry at the top of the project.
- On a phone a project's name has the row to itself and that menu, and wraps to two lines (40 letters show whole at 360px). The
  branch menu is a second 44px row under it, as wide as the screen, in an open project only (`headerOf` in `TreePanel.tsx`).
- The chosen row (tapped last, and the open file's) has **"…"** with the whole right-click menu. A long press opens it on any row.
- The name field has **Save** and **Cancel** by touch, and leaving the field does neither: closing the on-screen keyboard leaves it
  too. It stays in the DOM when it is scrolled out of view, so what was typed is not lost. The legend gives it its room.

Tabs: × is always there by touch, and "…" has the active tab's menu (Keep open, Close, Close all to the right, Close all). The
active tab is scrolled into view inside the tab strip.

Search: the whole panel scrolls, under its title and Close. One **Options** button folds "Search in" and the include and exclude
globs away (closed at first, "· on" when they limit the search), with the status line beside it: with the keyboard open
(390 × 420) two results are in view, also with Replace open. A result starts
just before its match, and the replace buttons always show by touch while Replace is open. The replace dialog wraps its lines and
cuts the unchanged text to 24 characters beside each change (`aroundChanges` in `searchModel.ts`).

No new telemetry event: `context_menu_opened` has `via: touch` for the "…" buttons too.

### An open file on a phone

Monaco does not officially support mobile browsers: reading, small edits and saving are the goal, and selecting more than a word,
the keyboard's suggestions and long typing stay weak. Tested in Chromium with touch and Android's user agent, never on a real
iPhone or Android phone.

- **The editor** (`windowOptions` in `monaco/setup.ts`, over `BASE_OPTIONS`, which Review keeps): on a phone
  no minimap and no folding, long lines wrap, narrow line numbers. By touch the text is 16px, also on a tablet: Monaco's own field
  has the size of its text, and an iPhone zooms the page for less (`textSize`, which the artifact source editor and version diff use too). Turning the phone switches live.
- **A diff is always one column on a phone** (`shownDiffView` in `diffView.ts`), also when Split is the saved choice, and Split is
  not offered. The saved choice is for wide windows: neither picking Unified on a phone nor an edit there overwrites it
  (`tabDiffView`), and the same tab is side by side again in a wide window.
- **The file bar by touch** has **Undo**, **Find in this file** and **Save** while there is text to edit; Save is always there and
  is enabled while something is unsaved, also with Auto save on. In a diff it has **Ask an agent about this** too, for the selection
  or the cursor's line. A press on these buttons leaves the focus alone, so the keyboard stays as it is. The language server, the
  problem counts, Ln/Col and "vs last commit" are at the top of the File activity sheet. Toasts stand above the bar.
- **Find** is Monaco's, as a bar over the whole width with 44px buttons (`monaco/monaco.css`). Match case, Whole word and Regex are
  hidden there: the Search panel has them.
- **The selection toolbar** (`selectionBar.ts`; a double tap selects a word) stands at the editor's lower edge by touch, away from
  the phone's own menu, which stands on the selection; at the upper edge when the selection ends down there. It stays while the
  keyboard opens and the text scrolls. With a mouse it is above the selection. Always whole inside the editor.
- **Markdown and SVG** show Preview or Edit, not both (`showsPreview` in `markdownLinks.ts`).
- **Images**: the name and size have their own line, given to the image while the tools are open; no file bar. Two fingers zoom around
  the point between them and move the image, by touch in any window. The tools are a low sheet under the image with one part at a
  time (Crop, Resize, Format, Save), all mounted, so nothing typed is lost; the sheet shrinks first, so the image keeps half of the
  screen. A crop handle is 44px for a finger and moves as far as the finger does; a tap beside the crop does not replace it. Back
  closes the tools.
- **The terminal panel** by touch has a 44px bar on top: drag it, or press **Full height** (over the whole editor; Back or a drag
  ends it) or Hide. With the keyboard open it takes at most 70% of what is left of the window. On [a turned phone](phone.md#a-turned-phone) it covers the
  whole editor, and either is in front: the one opened, touched or focused last (`front` in `index.tsx`). A file opened from the tree or the search shows
  in front of the terminal, which keeps running; the header's Terminal button brings it back. Upright both show again.

## Tree (`filesStore.ts`)

- Lazy: `files.tree { root, dir }` per folder on expand; root = `project.path` or `WorktreeInfo.path`,
  paths relative with `/`. Single-folder chains are compacted ("main/cli", "docs/rfc").
- Markers: files in any live worktree's `changedFiles` get a 7px dot per agent (green running,
  amber waiting on you, blue ready for review, neutral ink-3 when its turn ended) with a tooltip. On first load of a checkout the
  folders containing those files are expanded.
- Keyboard: roving tabindex per tree, ↑/↓, Home/End, → expand / first child, ← collapse / parent,
  Enter/Space open or toggle, `*` expands every sibling folder (tree convention), `-` collapses the
  folder (on a file or closed folder: its parent, and moves there). `aria-level`, `aria-expanded`,
  `aria-selected`.
- Expand / collapse (store): `collapseAll(root)`, `expandLoaded(root)` (every folder whose listing is
  loaded), `expandToDepth(root, n)` (loads level by level, at most 300 folders), `revealPath(root,
  path)` (expands the ancestors and sets `revealTarget`; the tree scrolls to the row and makes it the
  tab stop once it is rendered). Reveal active file also opens the project and switches it to the
  tab's checkout.
- Look follows the VS Code explorer: flush full-width 22px rows (13px text, no gap, square corners),
  10px indent per level, a rotating chevron for folders, a 16px file-type icon for files
  (`fileIcons.tsx`: Seti-like coloured glyph per exact name, `tsconfig*`/`eslint.config*`-style
  name, or extension; SVG or a short mono badge, never emoji; decorative, `aria-hidden`), and 1px
  indent guides per ancestor level; the guide of the folder holding the focused row (or of the
  focused open folder) is brighter. Project headers are uppercase 11px bold section headers with the
  same chevron. Row tooltip is the relative path.
- Rows are a fixed 22px pitch (44px [on a phone and by touch](#on-a-phone)) and windowed (only visible rows plus overscan are in the DOM).

## Git colours (`changesStore.ts`)

Like the VS Code explorer's git decorations, each shown checkout marks what it changed:

- What counts as changed (`files.changes { root }` → `@oide/git` `checkoutChanges`): in the
  project's main checkout, uncommitted work against HEAD (as VS Code); in an agent worktree,
  everything the branch changed since its base (`git diff <merge-base>` plus untracked files, the
  same set Review shows), committed or not. Untracked files are listed one by one; at most 5000.
- Changed files (modified, added, untracked) are green (`text-ok`) with VS Code's letter at the
  row's end (M, A, U; `!` amber for a conflict). Folders holding changes are tinted with the
  strongest status under them (no letter). Deleted files, and folders that only held deleted
  files, show as rows that are not on disk: red (`text-bad`) and struck through, letter D. They come
  from `visibleRows(root, state, ghosts)`, sorted in with the listing; a deleted folder opens from
  the changes, never from the disk. Tooltip "path • Modified"; screen readers hear ", modified" /
  ", contains changes". The legend under the tree explains M, D and the greyed-out ignored rows.
- Ignored files and folders are greyed out, as in the VS Code explorer: `files.tree` asks
  `@oide/git` `ignoredPaths` (one `git check-ignore -z --stdin` per listed folder, so `.gitignore`,
  `.git/info/exclude` and `core.excludesFile` all count, tracked files never do) and sets
  `FileNode.ignored`. `visibleRows` marks the row and everything under an ignored folder
  (`TreeRow.ignored`) and never compacts an ignored folder into a chain with one that is not. The
  name is `text-ink-3` (unless a git or problem colour applies), the file icon at 50% opacity;
  screen readers hear ", ignored by git". Outside a git checkout, or when git fails, nothing is
  greyed out. The flag is as fresh as the folder's listing.
- Language-server problems (see [Language servers](#language-servers)) win over the git colour of
  the name, as in VS Code: a file with errors is red (`text-bad`), with only warnings amber
  (`text-warn`), with the number of errors and warnings before the git letter; folders above it are
  tinted with the worst level. Screen readers hear ", 2 errors, 1 warning" / ", contains errors";
  the tooltip adds the summary.
- Refreshed on `git.changed` for the project (debounced 250 ms; the checkout watchers and every tree
  action emit it) and when the window gets focus.
- Right-click a changed file or a folder holding changes: **Discard changes** (VS Code's undo
  arrow). A deleted row's menu is only Discard changes (restore) and Copy path. A confirm says what
  happens: "goes back to the last committed version" (main) / "the version this branch started
  from" (worktree), "is new, so it will be deleted" (title "Delete X?"), or "will be restored"
  (title "Restore X?"), plus unsaved edits that would be lost. Then `files.discardChanges { root,
  paths }` (`discardCheckoutChanges`: `git restore --source=<HEAD or merge-base> --staged --worktree`
  for tracked paths, which also removes files missing from the source; `git clean -f` for untracked
  ones; only paths it reports as changed are touched; literal pathspecs; `..`, absolute paths and
  `.git` refused). Open tabs of the files reload from disk (`onTabsReloaded`), tabs of deleted new
  files close, the folders and colours refresh. It does not go through the trash. Telemetry:
  `file_changes_discarded { files, checkout }`.

## Managing files (`TreeActions.tsx`, `treeOps.ts`)

- Right-click a row (or the ContextMenu key / Shift+F10 on a focused row) for the `ContextMenu`:
  New file…, New folder…, Cut, Copy, Paste, Copy path, Copy relative path, Reveal in File Explorer /
  Finder (`shell.revealPath`), Rename…, Delete. Right-click a project header for the root's New file,
  New folder, Paste, Copy path and Reveal; the per-project folder menu also has New file / New folder.
- New file / New folder: an inline name field at the top of the target folder (the folder itself,
  or a file's folder; it expands). Type the name with its extension (`/` makes missing folders:
  `utils/helpers.ts`). Enter creates (`files.create`), Esc cancels, leaving the field commits a
  valid name (not [by touch](#on-a-phone)). A new file opens in the editor. Problems show under the field as you type, a missing
  name (nothing, or nothing after the last `/`) only once Enter was pressed on it, which keeps the field open
  (`validateName`: empty, leading/trailing spaces, `..`, `.git`, Windows-reserved names and
  characters, a name already in the folder, case-insensitive); a refusal from main keeps the field open.
- Rename (F2): the same field on the row, the stem selected ("index" of "index.ts"); a compacted
  chain renames its last folder. `files.rename`. Open tabs under the old path follow it with their
  unsaved edits (`onTabsMoved` re-keys the editor models; the language follows the new name), and so
  do recents and open folders.
- Cut / Copy / Paste (Ctrl/Cmd+X, C, V on a row; the clipboard is oIDE's own, in `filesStore`):
  Paste goes into the row's folder in any project or worktree (`files.copy`). A copy whose name is
  taken becomes "name copy.ext", "name copy 2.ext"; a cut row is dimmed, a move refuses a taken name
  and its tabs follow it. Copy path / relative path use the system clipboard.
- Delete (Delete, Cmd+Backspace on macOS): a confirm ("Delete X?", the folder note, unsaved edits
  in its open tabs are lost) then `files.delete` moves it to the Recycle Bin / Trash
  (`shell.trashItem`); its tabs close.
- Main (`handlers/files.ts`): project and worktree roots only (never artifact folders), the
  parent folder goes through the path guard and the entry itself is not resolved, so renaming or
  deleting a symlink acts on the link; `.git` is refused; a folder cannot go into itself; moves to
  another disk copy then delete. Each success refreshes the quick-open index and the git status.
  Telemetry: `file_managed { action, crossCheckout }`.

## Run scripts and terminals

- Detection (main, `services/scripts.ts`, `scripts.list { root }`): reads only the checkout's top
  folder, never runs anything. package.json `scripts` → `<pm> run <name>` (pm from `packageManager`,
  else `pnpm-lock.yaml` / `yarn.lock` / `bun.lock(b)`, else npm; on Windows `npm.cmd` / `pnpm.cmd` /
  `yarn.cmd` when on PATH, because PowerShell's default execution policy refuses `npm.ps1`);
  deno.json(c) `tasks`; composer.json `scripts`; Makefile targets (not `.PHONY`, variables, pattern
  or file targets); justfile recipes; fixed verbs for Cargo.toml, go.mod, *.sln / *.csproj,
  gradle(w), pom.xml and Django's manage.py. Names that are not plain words (spaces, shell
  metacharacters) are skipped, and so is the placeholder "test" script `npm init` writes in package.json (its body
  says "no test specified" and it always fails), so [Suggested checks](screen-settings.md#suggested-checks) never
  offers it either. At most 100 per source; manifests over 1 MB are ignored.
- Run (`scriptsStore.ts`, toolbar play button, shown only when scripts were found): like the other
  toolbar buttons it acts on the open trees, a portalled menu of each open checkout's scripts
  (prefixed "project ›" when more than one open tree has scripts; the hint is the package manager or the source file; the
  tooltip is the command). Lists refresh when the window regains focus or the button is pointed at
  (at most every 4 s). Picking one opens a new terminal tab that runs it: `terminal.runScript { cwd,
  scriptId }`. Main finds the script again by id in that checkout and types its command into a new
  **interactive** shell (`TerminalService.create({ input })`, written after the shell's first
  output), so the shell stays open after the script ends and ↑ re-runs it, as in VS Code. The
  renderer never sends a command line (SEC-05). Telemetry: `script_run { runner }`.
- Terminal panel (`TerminalDock.tsx` → `components/terminal/TerminalTabs.tsx`): one tab per session
  (play icon for scripts, "project › Terminal N" for shells, "exited N" / "failed" once over), a
  close × per tab that kills its process (Delete on a focused tab; a running script or install asks
  first in an in-app dialog, "Stop {title}?" with Stop and close (danger) and Cancel, Esc = Cancel and
  focus back where it was; an idle shell or a finished script closes without asking), ←/→/Home/End between tabs,
  "New terminal" (in the active file's checkout, else the first project's), and Hide (terminals keep
  running). A checkout whose worktree is gone (its agent merged, discarded or cleaned up while one of
  its files stayed open, or the tree still showed it) falls back to the project folder once git's
  worktree list has loaded (`liveCheckout.ts`); the tree, Run and Search use the same rule, so none of
  them asks main for a folder it no longer allows. Top edge drags (and ↑/↓ on the focused separator) between 120px and 70% of the window;
  closing the last tab hides the panel; showing it with none open starts a shell. Closing a tab (× or Delete) moves focus to the neighbouring tab, or to New terminal when none remain.
- Sessions (`stores/terminals.ts`) are grouped (`files`, `agent:<id>` for Focus) and outlive their
  view: each keeps its own xterm (`TerminalView.tsx` moves the xterm element into whichever host
  shows it), so a dev server keeps running across screens. Terminals of an agent that is archived or
  removed, and Files terminals inside its worktree, are closed so Windows can delete the folder.
- Copy and paste in every terminal (Files and Focus › Terminal; keys in
  `components/terminal/clipboardKeys.ts`). Windows and Linux, as in Windows Terminal: Ctrl+C copies
  while text is selected (and clears the selection, so the next Ctrl+C interrupts again), else it
  stays ^C; Ctrl+Shift+C always copies; Ctrl+V / Ctrl+Shift+V paste; Ctrl+Insert / Shift+Insert too.
  macOS: Cmd+C / Cmd+V through the Edit menu to xterm's own handlers. Right-click (or the menu key)
  opens Copy, Paste, Select all and Clear. Paste reads `navigator.clipboard` (allowed for the app
  page only) and goes through `term.paste`, so bracketed paste and `\r` line endings follow xterm.

## Editor (`EditorPane.tsx`, `monaco/setup.ts`)

- `monaco-editor` from the local package, lazy chunk (Monaco loads only when a file opens). Imports
  `monaco-editor/editor` (API), `features/register.all` (contributions, diff editor, codicons) and
  `languages/definitions/register.all` (Monarch tokenizers; JSON uses the JavaScript one). No
  built-in TS/JSON language services (workers): language features come from language servers, see
  [Language servers](#language-servers). The editor worker is `?worker&inline` (blob URL, allowed by `worker-src blob:`,
  works under `file://`).
- Theme `oide-dark` from the tokens (ground background, `#5E6774` line numbers, `#1B2333`
  selection, keywords `#C4A7E7`, strings `#A8E0C6`, types `#9DBBFA`, comments `#7A8494`).
- Minimap on the right of the Files editor (`FILE_MINIMAP` in `monaco/setup.ts`): the whole file in
  miniature with the slider always shown over the lines in view; click to jump, drag the slider to
  scroll. None [on a phone](#an-open-file-on-a-phone). Themed from the tokens (editor ground, soft `#9AA3AE` slider, accent selection, amber find
  matches). Diff editors and artifact source editors keep `BASE_OPTIONS`' minimap off.
- At most one live editor; one model per tab with saved view state; models of closed tabs are disposed.
- Ctrl/Cmd+S or Save → `files.write`. Files over 5 MB open read only; binary files other than
  images show a notice.
- Auto save (Settings › Editor › Auto save, `editor.autoSave`, on by default; `autoSave.ts`): an
  edited file is written `AUTO_SAVE_DELAY_MS` (1 s) after the last edit, with no toast, so Ctrl/Cmd+S
  is never needed (it still saves at once, with its "Saved" toast). The timer follows the model, not
  the editor, so a pending write still lands after leaving Files, and a renamed tab writes to its new
  path. Writes of one file run one after another. Before each auto save the file is read: if it no
  longer holds what the tab last read or wrote (an agent, Replace, Source Control changed it, or it was
  renamed, moved or deleted under the tab), nothing is written and a toast says auto save stopped for
  it; Save overwrites. A failed or stopped auto save toasts once (until a write works again), keeps the
  dot and brings the Save button back; the next edit tries again (never a retry loop). A rename,
  move, delete or Discard changes holds the auto saves of the files it touches until it is done
  (`setPendingSavesHolder`), so none lands on an old path or undoes the discard. Editing pins the tab's view (`setDiffView`),
  so the save that makes a clean file "changed" does not swap the editor for its diff. Turning the
  setting on writes files already edited; turning it off drops pending writes.
- Cut / Copy / Paste work from the keyboard and Monaco's context menu (Paste reads the system
  clipboard, which main allows for the app page only; see [security](security.md)).
- The context menu is an opaque card (`menu.*` colours in `oide-dark`: `#15181D` card, `#343A44`
  border, `#1E2430` selection, `#262B33` separators). With `fixedOverflowWidgets` Monaco draws it in
  a shadow root on the editor's host element, outside `.monaco-editor`, where the theme's
  `--vscode-*` variables are not defined, so it rendered see-through. `setup.ts` therefore adds
  `.monaco-component.oide-monaco-host` to every editor and diff editor host
  (`onDidCreateEditor` / `onDidCreateDiffEditor`), and `monaco/monaco.css` sets the shape variables
  standalone Monaco leaves undefined (radius `--radius-md`, 1px border, `--shadow-tip`, Inter).
  E2E: `files-lsp.spec.ts` checks the menu's background and border.
- Markdown preview (`MarkdownPreview.tsx`, `markdownLinks.ts`, `lib/markdown.ts`): `.md`,
  `.markdown`, `.mdown`, `.mkd` and `.mkdn` files (not `.mdx`, whose JSX the sanitiser would drop) open
  on their rendered page. **Edit** shows the Monaco source on the left half and the live page on the
  right (re-rendered 150 ms after the last keystroke; the page scrolls with the source,
  proportionally); **Preview** hides the source again. Toggle with the status bar's "Markdown view"
  buttons (`aria-pressed`) or Ctrl/Cmd+Shift+V (`files.togglePreview` in the Files scope, rebindable;
  ignored inside a terminal, where it pastes). The choice is per tab in `filesStore.mdView`, follows a
  rename, and is forgotten when the tab closes, so a file always reopens in the preview. Jumping to a
  line (search result, quick open `file.md:12`, Review "Open in editor") switches the tab to Edit. In
  the preview the status bar hides Ln/Col; Save still works for unsaved edits.
  Rendering: `renderMarkdown` (shared with doc artifacts): GFM through its own `Marked` instance,
  front matter stripped, DOMPurify (no `<style>`, `<form>`, `<input>`, `<iframe>`, `style`
  attributes); GFM task items draw a box (`oide-md-task`) as `<input>` is dropped; colour values get
  a swatch (see [screen-artifacts](screen-artifacts.md) › Doc preview; `.oide-md-swatch` in `styles/app.css`). Styles are scoped
  to `.oide-md-file` (`MarkdownPreview.css`), not the shared `.oide-md`. Links never navigate the
  window: https opens the system browser, `#heading` scrolls to the heading with that GitHub-style
  slug, a relative or `/`-rooted link opens that file of the same checkout in a tab (links that climb
  out of the checkout and other schemes do nothing). Relative images do not load (the page has no
  file URL).
- SVG preview (`ImageViewer.tsx`, `imageFiles.ts`): `.svg` files work like Markdown: they open on the
  rendered image, **Edit** shows the Monaco source beside the live image (redrawn 150 ms after the
  last keystroke), the status bar group is "SVG view", Ctrl/Cmd+Shift+V toggles, a jump to a line
  switches to Edit, and a changed SVG opens on its changes. The image is drawn through `<img>` from a
  `data:image/svg+xml` URL, never inlined into the page, so its scripts and event handlers never run
  and it loads nothing from the network. A broken SVG shows a note in place of the image.
- Image viewer (`ImageViewer.tsx`): png, jpg/jpeg, gif, webp, avif, bmp and ico tabs have no model;
  `files.readImage { root, path }` returns the bytes as base64 (image extensions only, path guard, at
  most `MAX_IMAGE_BYTES` = 25 MB) and the viewer shows them as a `data:` URL on a checkerboard
  (`.oide-checker`, `ImageViewer.css`) with the file name, pixel size and weight. **Fit** (never
  enlarges), **100%**, zoom out / in (10%-1600%, also Ctrl/Cmd + wheel); 200% and up draws pixels
  crisp. Raster images never open on their changes (no text to compare). Discard changes reloads the
  image.
- Image tools (**Edit image**, a 272px panel beside the viewer; also for SVG previews): **Crop**
  (drag on the image to pick the part to keep, drag inside to move, a corner handle to resize; X / Y /
  W / H fields; aspect ratio Free, 1:1, 4:3, 3:2, 16:9, 9:16), **Resize** (width / height, Keep aspect
  ratio, 25-100% presets), **Format** (PNG, JPEG, WebP, ICO; quality for JPEG / WebP; ICO is capped at
  256 × 256 and wraps a PNG), **Optimize for web** (WebP at 80%, at most 1920 px on the long side).
  The Result line shows the output size and weight against the original (encoded 350 ms after the
  last change). Encoding is a canvas in the renderer (`imageEncode.ts`): large reductions halve step
  by step, JPEG gets a white ground, re-encoding drops metadata (EXIF, GPS), an SVG is rasterised at
  the output's scale so it stays sharp. **Save copy** writes `<name>-edited.<ext>` (or `<name>.<ext>`
  when the format changes; editable, a path in the checkout) and opens it; **Replace original**
  (same format, raster only, asks once more) overwrites the file and reloads it.
  `files.writeImage { root, path, base64, overwrite }` (main, `services/image-files.ts`): project or
  worktree only, never inside `.git`, extension png / jpg / jpeg / webp / ico, strict base64 whose
  magic bytes match the extension, refuses an existing path unless `overwrite`, and never writes
  through a symlink. Telemetry: `files_image_opened { format }` once per tab, `files_image_edited`
  on a save.
- Changes view (`diffView.ts`, `EditorPane.tsx`): a file the tree colours as modified, renamed or
  conflicted (`useChanges` for the tab's checkout, kept loaded by the screen even when the tree shows
  another checkout) opens on its changes in Monaco's diff editor, against the same version as the
  colours: the last commit in the main checkout, the merge-base with the base branch in an agent
  worktree. `files.original { root, path, oldPath? }` reads it (`originalContent` in `@oide/git`:
  `git cat-file blob <HEAD or merge-base>:<path>`, no filters or textconv; `missing` for a new path,
  `binary` for binary or over 5 MB, which falls back to the plain editor with a note). The right side
  is the tab's own model, so it stays editable: unsaved edits, the ● dot, Ctrl/Cmd+S, Ln/Col and
  "Ask an agent about this" (context menu) work as in the plain editor; the left side is read only.
  The status bar's "Changes view" buttons (`aria-pressed`): **File** (the plain editor), **Unified**
  (one column, removed lines above added ones) and **Split** (side by side;
  `useInlineViewWhenSpaceIsLimited` off, so a narrow pane of a wide window keeps the pick; a phone is
  the exception and [always shows one column](#an-open-file-on-a-phone)). The choice is per tab in
  `filesStore.diffView` (follows a rename, forgotten on close); picking a layout also makes it the
  default for the next changed file (`filesStore.diffLayout`, saved in `localStorage`
  `oide.files.diffLayout`, Unified at first). A changed Markdown file opens on its changes too; its
  Preview / Edit buttons (or Ctrl/Cmd+Shift+V) leave them, so its Changes view has no File button.
  The original is read again when the checkout's changes reload (`git.changed`, window focus), so a
  commit moves the left side; a file that no longer differs shows the plain editor. New (added,
  untracked) files open in the plain editor: every line would be an addition. Telemetry:
  `files_diff_view { view }` on a switch.
- Selection toolbar: "Ask an agent about this" (→ Spawn with a file context chip
  `{ kind: 'file', path, title: 'StatusBar.tsx:5-6' }`, also in the context menu) and "Send to <agent>"
  when an agent is editing the file (`agents.send` text with the path, lines and snippet).

## Language servers

ADR [0019](../../adr/0019-language-servers-in-main-with-a-monaco-bridge.md). Main:
`services/lsp/` (`language-servers.ts`, `jsonrpc.ts`, `convert.ts`), `handlers/lsp.ts`. Renderer:
`monaco/lsp.ts` (bridge), `lspStore.ts` (status and problems outside Monaco), `LspStatus.tsx`.

- Servers come from `contributes.languages` of extensions that are on for the project; the built-in
  **Languages** extension (`@oide/ext-languages`, see [extensions](extensions.md#built-in-extensions))
  covers TypeScript/JavaScript, Python, Rust, Go, C/C++, CSS, HTML, JSON, YAML and Bash with the
  servers installed on PATH (or in the checkout's `node_modules/.bin`). The first matching
  contribution (by extension, or whole file name) wins.
- Servers that come with oIDE ([ADR 0020](../../adr/0020-bundle-common-language-servers.md)):
  TypeScript/JavaScript (`typescript-language-server` + TypeScript 5.9), CSS, HTML and JSON
  (`vscode-langservers-extracted`) and YAML (`yaml-language-server`) ship in
  `<resources>/language-servers` (`packages/language-servers`; in development the workspace
  `node_modules`). When a built-in server's command is not on PATH or in the checkout, main runs the
  bundled script with the user's `node` (`LanguageServiceOptions.bundled`); the status tooltip says
  "comes with oIDE". The user's own install always wins. Without Node.js the server is "not
  installed" and Install installs Node.js (`winget install --id OpenJS.NodeJS.LTS -e` on Windows,
  `brew install node` on macOS; Linux keeps the npm command).
- TypeScript 7 workspaces: TypeScript 7 is the native compiler and has no `tsserver.js`, and
  `typescript-language-server` only runs a tsserver. It tries the workspace's TypeScript, then the
  one next to itself; for a user's global server next to a global TypeScript 7 both fail and it
  exits with "The TypeScript of the workspace (TypeScript 7.x ...) provides no tsserver.js". So main
  always passes the built-in TypeScript server `initializationOptions.tsserver.fallbackPath`: the
  `lib/tsserver.js` of the TypeScript 5.9 oIDE ships (`bundledInitializationOptions` in
  `packages/language-servers`, `LanguageServiceOptions.bundledInitOptions`), whichever copy of the
  server runs. A usable workspace TypeScript still wins; the extension's own init options win key by
  key over oIDE's.
- Missing servers: the first time a document's server is "not installed" (and it has an install
  command), a sticky toast asks "<server> is not installed. Install it now? It runs: <command>.
  Later: click "<server> not installed" in the tab bar." with Install, Don't ask again and Dismiss (×)
  (`lspInstall.ts`, once per language per run). Don't ask again is remembered per language
  (`localStorage` `oide.lsp.installDeclined`) and that language is never asked about again. Dismiss
  only closes the toast: nothing is stored or counted, so the next run asks again. (Toasts keep
  Dismiss after their buttons whenever they are sticky, even with a second answer; only a second
  answer on a toast that times out takes Dismiss's place, `components/frame/Toasts.tsx`.)
  Install opens a terminal in the Files panel ("Install <server>", download icon) through
  `lsp.install { root, path }`: only the document goes over IPC; main takes the install command
  from the extension's manifest (SEC-05), types it into a new interactive shell in the checkout, and
  then looks for the server on PATH every 3 s for 10 minutes, starting it as soon as it is there.
- One server per (language, checkout): the main checkout and each agent worktree get their own,
  rooted at that folder. It starts on the first open tab of its language and stops 3 minutes after
  its last tab closes, when the project is untrusted or removed, when the extension goes off, when
  the worktree is deleted (before the folder is removed), and on quit (`shutdown` + `exit`, then the
  process tree is killed). At most 8 run at once. A crash restarts it (1 s → 30 s backoff) with its
  open documents; after five crashes in three minutes it stays failed.
- Only trusted projects (servers run repository code). Untrusted: the file status bar says "Language server
  off" with the reason in its tooltip.
- Sync: binding a tab's model sends `lsp.open { root, path, version, text }` (the model's version
  id, full text; files over 4 MB and read-only tabs are not sent); edits send `lsp.change` 200 ms
  after the last keystroke, and every feature request flushes a pending change first; closing the
  tab sends `lsp.close`. Rename follows the tab (close + open under the new path). Saving sends
  `didSave` from main's `files.write`.
- Features (Monaco providers registered for every language; they answer only for Files tabs, so
  Review's diff editor is untouched): hover; completions as you type (trigger characters `.` `:`
  `<` `"` `'` `/` `@` `#` `$` `>` `-`), with documentation fetched on focus
  (`lsp.resolveCompletion`, by the item's index in main's last result); signature help on `(` and
  `,`; Go to Definition (F12, Ctrl/Cmd+click), Go to Type Definition, Go to Implementations; Find All
  References / Peek (Shift+F12); highlights of the symbol under the cursor; Go to Symbol
  (Ctrl/Cmd+Shift+O) and the outline; Format Document (Shift+Alt+F). A definition in another file
  opens it as a tab at that place in the same checkout (`registerEditorOpener` → `onOpenLocation`);
  a peek of other files reads them into helper models (at most 20 per peek, 40 kept) that a tab
  opened on the file later adopts with the content on disk. Locations outside the checkout (a
  library in the server's own install folder) are dropped by main.
- Diagnostics: `lsp.diagnostics { root, path, version?, diagnostics }` (at most 500 per file) become
  Monaco markers (squiggles, the overview ruler, F8 / Shift+F8), the tree colours above and the
  Problems list in File activity (errors first, then warnings, infos, hints; at most 100 shown; a
  click puts the cursor on it). A stopped server clears what it published.
- Fix with an agent (`problems.ts` builds the goal): the Problems header's "Fix with an agent" (one
  problem) or "Fix all with an agent" (several), a row's agents icon (shown on hover or focus, when
  there are several), and the editor's quick fix on a problem (its hover's Quick Fix, the light bulb,
  Ctrl/Cmd+.: "Fix with an agent" for the problems under the cursor and "Fix all N problems in this
  file with an agent") open Spawn in the file's project with the file as a context chip and a goal
  quoting each problem (severity, line and column, source and code, message; errors first; at most
  50, the rest counted). The goal asks the agent to fix the cause rather than silence the check,
  update callers, run typecheck / tests / lint and explain each fix. The user reviews or edits it and
  starts the agent from Spawn. Not offered for a file outside every project. The quick fix is a
  Monaco code action (`registerCodeActionProvider` + the `oide.fixProblemsWithAgent` command in
  `monaco/lsp.ts`, handed to the screen through `setLspFixHandler`); `monaco.css` gives the quick
  fix menu a 200px minimum width, since Monaco measures it short in the UI font.
- File status bar (`LspStatus.tsx`): problem counts (error and warning icons; click = next problem, F8) and
  the server: a dot (green running, grey starting, amber not installed, red failed, dim when off)
  and its name; the tooltip explains the state. Its menu has Restart language server (or Try again)
  and, when the command was not found, Install (the same terminal as the toast's Install; offered
  even after Don't ask again).
- Telemetry: `language_server_started { language, outcome }` per start attempt;
  `language_server_install { choice, via }` for Install / Don't ask again (toast, `declined`) and Install (menu); Dismiss sends nothing.
  `files_problem_fix { via, severity, problems }` when Fix with an agent opens Spawn.

## Dependency versions

Main: `services/npm-registry.ts`, `handlers/deps.ts`. Renderer: `dependencies.ts` (pure: parse,
compare, goal) and `monaco/npmVersions.ts` (hints, hover, click). Contract: `deps.latest` in
`packages/protocol/src/dependencies.ts`.

- An open `package.json` (not under `node_modules`) gets an inline hint after each version in
  `dependencies`, `devDependencies`, `peerDependencies` and `optionalDependencies`: `↑ 5.4.0` in the
  link blue when the public npm registry has a newer `latest` (amber for a major upgrade; a 0.x
  minor counts as major), a dim `latest` when the spec already names it, nothing when the registry
  does not have the package (private or unpublished). A spec on a prerelease ahead of `latest`
  (`2.0.0-alpha.21` while latest is 1.6.4) follows its channel: the newest dist-tag above it.
- Only plain registry specs are compared (`^1.2.3`, `~5.9`, `1.2.3`, `>=18`, `5.x`, `npm:pkg@^1`
  aliases by their target); `workspace:`, `file:`, `link:`, `catalog:`, git / URL specs, tags,
  `*`, unions and upper bounds get no hint. The scanner keeps positions and tolerates a file being
  edited (missing commas, comments, an unterminated string). Hints follow edits and are recomputed
  600 ms after the last keystroke.
- Hovering a version shows the package, the latest version and an "Open on npm" link.
- Clicking an `↑` hint (or the editor context menu's "Upgrade this dependency with an agent" on its
  line, which also works from the keyboard) opens Spawn with the package.json as a context chip and
  a goal to read the changelog, release notes and migration guides between the two versions, update
  the version (keeping its range style) and the lockfile, fix breaking changes, adopt the
  improvements that make the code simpler, faster or safer, run typecheck / tests / lint, and
  summarise what changed. The user reviews or edits the goal and starts the agent from Spawn.
- Lookups run in main: one `GET https://registry.npmjs.org/-/package/<name>/dist-tags` per
  package (only the name leaves the computer), cached 30 minutes (2 minutes after a failure, no
  retry loop), at most 8 in flight, 10 s timeout, 64 KB body cap, versions validated before use.
- `.npmrc`: main reads the `registry` and `@scope:registry` keys of the `.npmrc` files from the
  package.json's folder up to the checkout root (nothing else, never auth lines, never the home
  `.npmrc`). A default registry that is not the public one turns the lookups off for that file
  (`status: 'private-registry'`); a scope sent to another registry is never asked about.
- Settings › Privacy › Package versions › Show newer npm versions (`editor.npmVersions`, on by
  default) turns all lookups off; switching it redraws open editors at once. `OIDE_NPM_REGISTRY=off`
  does the same for e2e, so tests never reach the network.
- Only project and agent-worktree checkouts; the path must be a `package.json` inside the checkout
  (path guard as for `lsp.*`).
- Telemetry: `files_dependency_upgrade { bump, via }` when a hint opens Spawn;
  `setting_changed { key: 'editor.npmVersions' }`.

## Search

`SearchPanel.tsx`, `searchStore.ts`, `searchModel.ts`, `ReplaceDialog.tsx`; main:
`services/file-search.ts`. Opened by the header button, the toolbar's search icon, Ctrl/Cmd+Shift+F
(`files.search` in the Files keymap scope; rebindable) or the "Search in files" command.

- Form: "SEARCH" label and close; a replace toggle (chevron, `aria-expanded`); the query field with
  Match case (Aa), Match whole word (ab) and Use regular expression (.*) toggles (`aria-pressed`);
  the Replace field with Replace all; "Search in" (the current project's checkout, or all projects in
  scope) when more than one project is in scope; "Files to include and exclude" (comma-separated
  globs: a name without `/` matches at any depth, `src/**` is relative to the root, a folder covers its
  contents, `{a,b}` and `[...]` work). Invalid regexes are reported inline and not searched.
- Searches as you type (250 ms) and on Enter (which drops the pending debounce, so a search never runs twice); Esc cancels a running search. `files.searchContent`
  returns at once; batches arrive as `files.searchResults { searchId }` (25 files or 80 ms), the last
  with `done`, `truncated` and stats. The status line reads "Searching…" with Cancel, "N results in
  M files", "No results." or the first-2000 note.
- Results are grouped by file (name, folder, project when searching several, count badge, collapse)
  with one 23px row per match: line number and a mono preview cut around the match, the match on
  `review-line`. Clicking a match opens the file in its checkout and selects the match in Monaco.
- Replace: with the replace field open, each match row shows the old text struck through on
  `bad-line` and the new text on `ok-line`; per-match "Replace" and per-file "Replace all in <file>"
  buttons appear on hover or focus (by touch they always show). Every replace (one match, one file or Replace all) opens a confirm:
  per file a checkbox, "<agent> is changing this file" when `files.editingAgents` says so, and the old
  and new text of each matched line (`data-kind` del/add rows in the Review colours). While replacing, Cancel is disabled and Esc / scrim clicks are ignored, so the dialog stays until the operation finishes. Confirm sends only
  the checked files' listed matches to `files.replace`; files changed since the search come back
  `stale` and are left alone (warning toast), then the search runs again. Regex replacements expand
  `$1`, `$<name>`, `$&` and `$$`.
- Main: `git grep -l -z -I` (`-F` text, `-P` regex, `-i`, `-w`; `-e <pattern> --`) lists candidate
  tracked files per checkout, and the checkout's untracked (not ignored) files from the index are
  scanned in main (`git grep --untracked` walks the whole tree and was 4x slower); each is read in main (path guard, 5 MB cap, binary check), matched with
  the same JavaScript regex replace uses (`buildSearchRegExp` in `packages/protocol/src/search.ts`) and
  hashed (sha256). Outside git, or when git has no PCRE for a regex, the checkout's file index is
  scanned instead. At most 4 searches run; a new one with the same id cancels the old. Security
  details: [security](security.md#search-and-replace-files).

## Quick open

Ctrl/Cmd+K finds files by name across the projects in scope; see
[desktop-shell](desktop-shell.md#command-bar). Enter sets `filesStore.pending`; the Files screen opens
the file in that checkout (selecting it in the project's menu), reveals it in the tree and, for
`name:42`, puts the cursor on that line. Opened files are remembered (`recent`, 50, localStorage) and
rank first.

## Performance

Measured on Windows 11 with a synthetic 100k-file git repo (`packages/p*/src/mod*/file*.ts`), through
`services/file-search.ts`:

| Step | Time |
| --- | --- |
| Index build (`ls-files --cached` + `status -uall`, in parallel) | 0.63-0.70 s (was 11-15 s with `ls-files --others` + `--deleted`) |
| Quick-open query (`file4242`, `mod77`, `f`, `src mod1 index`) | 50-105 ms |
| Search a rare string (1 hit) | 2.0 s total, about what `git grep` itself takes (2.1 s) |
| Search a common string (`export`, capped at 2000) | first batch 89 ms, done in 0.8 s |

The index is built once per checkout and refreshed in the background after watcher changes, so
quick open never waits for git after the first query. `git status` runs with `--no-optional-locks`
so it never holds the index lock an agent's git needs.

## Banner and activity

- `files.editingAgents { path: <absolute path> }` → banner: "<agent> is changing this file in its
  worktree. You're viewing main, so your edits won't clash." with "See agent's version" (switches the
  project's checkout and reopens the file there) and "Open agent" (Focus). Viewing the agent's own
  worktree gives a different sentence and "See main version". Amber when the agent waits on you; neutral, "changed this file in its worktree and its turn
  ended", when it is `turn-ended` or `waiting-on-job`.
  Re-queried on `agents.summary`.
- History: editing agents ("editing now · worktree x"; "waiting on you", "turn ended" or "waiting on a job" instead when that is its status), then `files.history` commits ("You",
  "<trailer> agent"; the oldest reads "created").
- Mentioned in: `files.mentionedIn { root, path }` (protocol addition) → artifact links.

## Files opened from outside the app

A file double-clicked in the file manager, passed on the command line or picked with **Open file…**
(command bar, the empty editor's "Open a file…") opens here: in its project and checkout when it is in
one, else alone as a loose tab (`external`) that reads and saves but has no tree, git, history,
agents or language server. See [file associations](file-associations.md).

## Closing tabs with unsaved changes
- `UnsavedChangesDialog.tsx` (`Dialog` from `@oide/ui`), opened by `closeTabs` in `index.tsx`, which
  awaits the answer (no `window.confirm`). It asks when a closing tab is still dirty after the pending
  auto saves were written: Auto save off, or its write failed or stopped.
- Title "Save changes before closing?"; lists the unsaved files by project-relative path (JetBrains
  Mono; with the project·checkout when they come from more than one), at most 8, then "and N more".
- **Save** (primary, focused on open): writes every listed file through the editor's saver
  (`saveTabs` → `setTabsSaver` → `Saver.save` in `autoSave.ts`, the same write as Ctrl/Cmd+S), then
  closes the tabs. When a write fails nothing closes: the dialog stays, names each failed file with
  why ("Couldn't save: …", shown even past the first eight) and an alert line; Save again, Don't save
  or Cancel. **Don't save** (danger) closes without writing. **Cancel**, Esc or a scrim click keep the
  tabs open. Focus is trapped while it is open and returns to where it was.

## Unsaved edits and load errors
- Each tab's unsaved state lives in the `useFiles` store (`dirty`, `setDirty`), and `EditorPane` reports
  it again from its models when it mounts and when it shows a tab. The tab dot, the Save button and the
  close warning survive leaving Files and coming back (with Auto save on, the dot shows only until the
  write lands). Closing a tab, including the last one, disposes
  its model, so reopening the file reads it fresh from disk.
- A folder that fails to load shows its error with a Retry button, on the root row and on each failing
  sub-folder row (Enter on a failed folder row retries too). Retry forces `loadDir(root, dir, true)`
  instead of leaving the tree broken until restart.

## Tests

`Files.test.tsx`: trees per project, revealed compacted folders, markers, lazy expansion via
click and ←/→, opening another project, switching to a worktree checkout; toolbar Collapse all /
Expand loaded / Expand to depth, the per-project menu (absent with one project in scope), `*` and `-`,
Reveal active file, quick-open requests; the Markdown view toggle (preview by default, button and
Ctrl+Shift+V, forgotten on close, Edit when jumping to a line, linked files open; no toggle for other
files; an SVG opens on its image with "SVG view", a raster image has no toggle or Changes view); the Changes view (changed files open unified, Split / File per tab, the last layout for the
next changed file, none for unchanged files, Markdown leaves it through Preview); search (sections, highlight, regex error, open at a match)
and replace (one match through the preview, stale refusal after an outside change); `visibleRows` /
`ancestorDirs` model; the unsaved changes dialog (Save writes and closes, Don't save, Cancel / Esc, several
files listed with "and N more", a failed write keeps the tabs open and names why). `autoSave.test.ts`
covers `Saver.save`; `components/terminal/TerminalTabs.test.tsx` the "Stop {title}?" dialog (Cancel
keeps the script running, an idle shell closes without asking). `markdownLinks.test.ts` (Markdown extensions, link resolution, checkout
escape, heading slugs) and `MarkdownPreview.test.tsx` (sanitising, task boxes, link routing).
`ImageViewer.test.tsx` (raster image read and size, zoom, resize with the aspect kept, Save copy, a
taken name refused, Replace original confirmation; Optimize for web and the ICO cap; numeric crop with
an aspect ratio; SVG drawn through `<img>` with no inline script, viewBox-only default size),
`imageFiles.test.ts` (extensions, data URLs, crop / fit maths, output names, the ICO container,
base64), `main/services/image-files.test.ts` (readable / writable extensions, magic bytes, strict
base64), `test/integration/files-images.test.ts` (IPC: read and write through the path guard, image
extensions only, mismatched bytes, conflicts, overwrite, no write through a symlink).
`packages/protocol/src/search.test.ts` (ranking, regex, replace, globs),
`apps/desktop/src/main/services/file-search.test.ts` (index, 100k-path query, git grep argument
safety, regex vs text, untracked / ignored / binary, cap, cancel, non-git scan, replace safety),
`test/integration/files-search.test.ts` (IPC validation and path guard),
`lib/quickOpen.test.ts` and `components/frame/CommandBar.test.tsx` (sections, `>`, `:line`),
`Lsp.test.tsx` (problem counts per file and folder, server state fan-out, tree colours and counts, the
Problems list and its Fix with an agent buttons, the status control's states and menu),
`problems.test.ts` (the fix goal: one or several problems, order, quoting, caps), the main-side LSP tests in
`apps/desktop/src/main/services/lsp/*.test.ts` (framing, conversion and path mapping, the service
against the fixture server `fixtures/fake-lsp.mjs`), `test/integration/lsp.test.ts` (IPC validation
and path guard), `e2e/files-lsp.spec.ts` (the built app starts a `typescript-language-server` shim
that runs the fixture: running status, problem counts, red tree row, Problems list, hover, the Fix with an agent quick fix opening Spawn), and
`e2e/files-search.spec.ts` (Ctrl+K opens a file; Ctrl+Shift+F finds and replaces one match),
`e2e/files-diff.spec.ts` (a changed file opens on its unified diff, Split shows both sides, the
right side saves, File shows the plain editor; an unchanged file has no Changes view).
Git colours: `changesStore.test.ts` (folder tints, deleted entries per folder, ghost rows in
`visibleRows`), `Files.test.tsx` (ignored rows and their contents in `visibleRows`),
`packages/git/test/ignored.test.ts` (`ignoredPaths` against a real repo), `TreeActions.test.tsx` (green M / U, red struck-through D, Discard changes on a
modified, a new and a deleted file), `packages/git/test/changes.test.ts` (against HEAD and against a
base branch with real repos, before the first commit, discard of each kind; `originalContent`
against HEAD and the merge-base, binary, missing, before the first commit).

Dependency versions: `dependencies.test.ts` (positions, half-edited files, spec forms and skips,
semver precedence, bump size, prerelease channels, the goal), `main/services/npm-registry.test.ts`
(`.npmrc` parsing and merging, dist-tags validation, cache and failure TTL, off switch, private
registry and scopes, concurrency), `Files.test.tsx` (a hint click opens Spawn with the goal),
`test/integration/deps.test.ts` (IPC validation, path guard, package.json only, off switch).

On a phone: `e2e/phone-files.spec.ts` (tapping only, three projects), `e2e/phone-files-editor.spec.ts` (an open file: edit, undo and
save, Find, the selection toolbar, a diff with Split saved, Markdown, an image, the terminal panel), `Files.test.tsx` › Files on a
phone and the selection toolbar, `ImageViewer.test.tsx` › Files images by touch, `Lsp.test.tsx`, `TreeActions.test.tsx` ›
Naming by touch, `searchModel.test.ts` (`aroundChanges`).

## Deviations

- Banner copy uses the agent's title ("Build the window shell layout is changing…") instead of the
  canvas's short name.
- Tabs get a close button. Ln/Col, Save and the view toggles sit in a file status bar under the
  editor (the canvas puts Ln/Col in the app status bar, which belongs to the shell); the tab bar
  holds only the file names.
- Folders sort before files, so `docs/rfc` lists above `src` in the oide tree.
- Editor: JetBrains Mono ligatures on (`fontLigatures`), and TypeScript / JavaScript use a derived
  Monarch tokenizer (`withFunctionNames` in `monaco/setup.ts`) that tints a name followed by `(` as
  `identifier.function` (`#9DBBFA`), like the canvas. Line numbers are `#7A8494` (5.0:1), not the
  canvas's `#5E6774` (3.3:1).

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `files.checkout` on a project's branch picker once an agent has a worktree (browse and edit the agent's files).
