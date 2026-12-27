# Files

Browse and edit files in main or in any agent's worktree.

## Tree

One tree per project in scope. Each project header has a checkout picker: **main** or any agent
worktree. Files an agent is changing carry a coloured dot per agent (green running, amber waiting
on you, blue ready for review, grey turn ended or waiting on a job), and their folders open on first load. Full keyboard
navigation (arrows, Home/End, Enter).

On a phone you see the tree or the search first. Tap a file to open it, and **‹ Files** to go back. **···** on the row you tapped
last, or a long press on any row, has rename, delete, copy, paste and discard. The clock button beside the tabs opens the file's
history and problems.

## Editor

Monaco, loaded when you open a file. Tabs show a dot when unsaved; Ctrl/Cmd+S saves. Files over 5 MB
open read only, and binary files show a notice.

In trusted projects, language servers add hover, completion, signature help, Go to Definition, Find
References, Go to Symbol, Format Document and problems (squiggles and a Problems list under File
activity). TypeScript/JavaScript, CSS, HTML, JSON and YAML servers come with oIDE (they run with your
Node.js); Python, Rust, Go, C/C++ and Bash use servers installed on your PATH, and oIDE offers to install
a missing one. In untrusted projects the status bar says "Language server off".

Select code and use **Ask an agent about this** to open Spawn with that file and line range as
context, or **Send to &lt;agent&gt;** when an agent is editing that file.

## Images

Image files (png, jpg, gif, webp, avif, bmp, ico) open in an image viewer instead of the editor. It
shows the file name, pixel size and weight. **Fit** never enlarges the image, **100%** shows it at its
real size, and the zoom buttons or Ctrl/Cmd + wheel go from 10% to 1600%. Images over 25 MB do not
open.

**Edit image** opens a panel beside the viewer with these tools:

| Tool | What it does |
| --- | --- |
| Crop | Drag on the image to pick the part to keep, or type X, Y, width and height. Aspect ratio: Free, 1:1, 4:3, 3:2, 16:9 or 9:16. |
| Resize | Set width and height, with **Keep aspect ratio** and 25% to 100% presets. |
| Format | PNG, JPEG, WebP or ICO, with a quality setting for JPEG and WebP. ICO is capped at 256 x 256. |
| Optimize for web | WebP at 80% quality, at most 1920 px on the long side. |

The Result line shows the new size and weight against the original. Saving re-encodes the image, which
drops metadata such as EXIF and GPS.

- **Save copy** writes `<name>-edited.<ext>` next to the original (or `<name>.<ext>` when the format
  changes) and opens it. You can edit the name.
- **Replace original** overwrites the file after one more confirmation. It works for raster images in
  the same format only.

SVG files open on the rendered image. **Edit** shows the source beside the live image, and the image
tools work on it too. The SVG is drawn as an image, so scripts in it never run and it loads nothing
from the network.

## Files from outside your projects

You can open a file that is not in any project, for example by double-clicking it or choosing
**Files > Open file...** in the command bar. It opens in a tab with its full path as the tooltip. You
can read and save it like any other file. It has no tree, git colours, changes view, history or agent
activity, and **Ask an agent about this** asks you to open its folder as a project first. oIDE can
open only that exact file, not its folder or other files beside it. Files from inside a project or an
agent worktree open in that checkout instead.

### Make oIDE your default editor

oIDE can open JavaScript (`.js`, `.mjs`, `.cjs`, `.jsx`), TypeScript (`.ts`, `.mts`, `.cts`, `.tsx`),
HTML, CSS and Markdown files. It never takes a file type over without you choosing it.

- **Windows:** the installer has a **Default editor** page. oIDE is always listed under **Open with**
  and in Settings > Apps > Default apps. The option "Make oIDE the default editor for .js, .ts, .html,
  .css and .md files" is off by default. If you tick it, the installer opens Windows' Default apps
  settings for you to confirm, because Windows keeps your own choice above the installer's. Updates keep
  your choice, and uninstalling oIDE puts the previous defaults back.
- **macOS:** oIDE shows in Finder's **Open With**. To make it the default for a type, use **Get Info >
  Open with > Change All**.
- **Linux:** oIDE is registered for these types. Make it the default in your desktop's default apps
  settings, or with `xdg-mime default oide.desktop text/markdown`.

## When an agent is changing the file

A banner says so: "&lt;agent&gt; is changing this file in its worktree. You're viewing main, so your
edits won't clash." When the agent's turn has ended, it says the agent changed the file instead.
**See agent's version** switches to the agent's checkout; **Open agent** opens it in Focus.

## File activity

On the right: agents editing the file now, its commit history (yours and agents'), and artifacts that
mention it.

Details: [screen-files](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/screen-files.md).
