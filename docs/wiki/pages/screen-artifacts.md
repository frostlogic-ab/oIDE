# Artifacts screen

The library of local designs, docs and whiteboards that you and your agents read and write. An
artifact is a folder of files (one entry file opens first); a claude.ai link becomes an artifact
through an agent that retrieves its files ([ADR 0014](../../adr/0014-multi-file-artifacts-retrieved-by-agents.md)),
and a Figma frame link through an agent that reads the frame with the user's Figma connector
([ADR 0047](../../adr/0047-figma-links-retrieved-by-agents.md)).
Design: [../raw/design/Artifacts.dc.html](../raw/design/Artifacts.dc.html). Store and on-disk
layout: [artifacts.md](artifacts.md). Frame, router and stores: [desktop-shell.md](desktop-shell.md).
Code: `apps/desktop/src/renderer/src/screens/Artifacts/`.

## New board… from anywhere

Autopilot needs a kanban board, so three places outside this screen's own buttons open **New artifact** with **Board**
and the project already chosen (`openNewBoard`, `newArtifactStore.ts`): the Command bar's **New board…**
(`oide.newBoard`) and **Create a board…** on the [Autopilot screen](screen-autopilot.md#past-runs) when there is no
board, and in a project's [setup list](setup.md#a-projects-setup-list) (for that project, with the title "acme-shop board"
filled in: `defaultTitle`). The project is the window's scope (the Autopilot inspector names its own); on All projects it is the only
project when there is just one, else No project until the person picks one. It is the same dialog (`defaultKind`,
`defaultProjectId`), hosted by this screen while it is on, over an open Viewer too, and by `NewArtifactDialogHost`
(`App.tsx`) on every other screen. Once created, the board opens. **+ New artifact** still starts on Doc. "Go to
Artifacts" is found by boards and kanban too.

## Layout (as designed)

- **Toolbar**: "Artifacts" (18px), kind tabs All / Designs / Docs / Research / Whiteboards / Boards (28px pills,
  `role="tab"`, arrow keys, each with its count of matches here: "Designs 4"; Research lists the
  [research records](#research-records) and Docs leaves them out), Project select, Sort select (see
  [Sort and the last folder](#sort-and-the-last-folder)), and one accent **+ New artifact** (the design's
  "Import from claude.ai" button is gone: importing is a secondary path inside New artifact), with
  **New folder** (folder-plus icon) just before it (see [Folders](#folders)) and **Research…** (the `research`
  icon) between them: it opens [Research with an agent…](research.md#the-dialog-research-with-an-agent) with the
  folder shown as `folderId` and the project scope as the project (on All projects the dialog asks for one).
  The record opens with its Agent panel on the research conversation once the list has it. The Command bar's
  "Research with an agent…" opens the same dialog on any screen (`researchStore.ts`, `ResearchDialogHost`).
  The Command bar's "New board…" (found by board, kanban, cards, tickets, backlog) opens New artifact with
  Board chosen, see [New board…](#new-board-from-anywhere).
  The search field sits in the header's actions slot (`<HeaderSlot name="actions">`), because a
  fifth control would wrap the designed toolbar at 1440px.
- **Grid**: `repeat(auto-fill, minmax(220px, 1fr))`, 12px gap. Each card is a `<button>` with a
  thumbnail (`ArtifactThumbnail`, `Thumbnail.tsx`) from `artifacts.thumbnail`: for a design, a JPEG
  snapshot that main rendered once for this version (a hidden, offscreen, sandboxed window on the
  same network-less `oide-artifact://` page, 1280x800 scaled to 640px wide, cached under
  `<userData>/artifact-thumbnails/`, see [artifacts](artifacts.md#grid-thumbnails-servicesartifact-thumbnailsts)),
  shown as an `<img>`, so no card runs a live page; for a doc, the first 6 KB of its Markdown,
  rendered; for a board or whiteboard, the drawing from its JSON (up to 1 MB). The renderer keeps
  what it got per artifact, version and update time for the session (the Wall aside reuses it).
  It is decorative (`aria-hidden`, no pointer events), loads when the card nears the viewport
  (IntersectionObserver) and falls back to the design's stylised kind blocks for version-0 cards, a
  running or failed retrieval, a broken import, while the first snapshot is being taken, or when
  main has none (the snapshot failed or timed out, dev:web). Then the title,
  "<type badge> · project" and a third line. The **type badge** (`ArtifactKindBadge.tsx`, keyed by `kindTabOf`) is the
  kit's `Badge` with an icon and a label, the same size for all five: Design (`frame`, pink), Doc (`file`, neutral),
  Research (`research`, accent), Whiteboard (`whiteboard`, violet), Board (`board`, brown); none is a status colour
  ([design-system](design-system.md#colour)). It is on the second line, so the title keeps its width. Normally the use line: "Being written by an agent" (green),
  "Written by an agent · 1h ago", "Read by 2 agents", "Not used by agents". While a retrieval runs:
  a running-green dot that pulses (`motion-safe:animate-pulse`, still under prefers-reduced-motion)
  and "Retrieving with an agent"; after a failed one: a red alert icon and "Retrieval failed" (no
  files yet) or "Update failed" (the current version stays). A **broken import**
  (`meta.brokenImport`: a link-only import made by an older oIDE) shows a red `Import has no
  content` badge. Icon plus text everywhere, never colour alone. Selected card = accent border.
  A dot after the title marks an artifact whose agent works (green, "Agent working": queued, starting,
  running) or waits for a permission or an answer, or its turn ended on an action Auto mode blocked (`autoBlocked`, until
  the person writes) or without the [Vault](vault.md)'s answer (`restsOnVault`) (amber, "Agent needs you"; `artifactAgentWaits`); the reason is its tooltip
  and accessible name (`artifactAgentMarks` in `stores/agents.ts`). Artifact agents are not on the Wall,
  so this, the rail and notifications are where the person sees them (see *Where artifact agents live*).
  Double-click opens it. Dropping files on the grid opens New artifact on the Files import with
  them chosen.
- **Detail pane** (320–380px, `panel`): 190px live preview, title with Rename and Delete (trash
  icon) beside it, "Kind · project · origin" (origin "from claude.ai" or "from Figma" for a link), Open,
  Give to an agent, **Plan the build…** (designs only, see [Plan the build](#plan-the-build)), **Update** (refresh icon, accessible name "Update from claude.ai" or "Update from
  Figma"; only for a claude.ai or Figma link with files and no retrieval running or failed), **Open in
  claude.ai** or **Open in Figma** (`openLinkOf`), a line
  "Retrieved 2h ago. Not synced: Update gets the latest version.", the retrieval block when one is
  running or failed, AGENTS USING IT, HISTORY (with "Compare versions"; "No versions yet." at
  version 0). With no files yet (version 0) the retrieval block takes the preview's place; for a
  broken import the **fix panel** does (`FixImportPanel.tsx`, below).
- **Retrieval block** (`Retrieval.tsx`, detail pane and open view):
  - *Retrieving*: pulsing green dot, "Retrieving from claude.ai" (or "Retrieving from Figma"), one
    line ("An agent is opening the link with your Claude Code CLI and copying its files here." or, for
    Figma, "An agent is reading the frame with the Figma connector of your Claude Code CLI and writing
    it as a design here.", then "The artifact fills in when it is done." or, on an update, "You're
    seeing v3 until it's done."), the agent's live status from the
    agents store in a `role="status"` box (status dot, agent title, status label, last activity line
    in mono; "Waiting for a free slot (Settings › Agents › Max running)." when queued; "It needs you:
    open the agent to answer." on a permission prompt or question), **Open agent** (Focus) and
    **Cancel**.
  - *Failed*: red card, alert icon, "Retrieval failed" / "Update failed", the agent's reason
    (`retrieval.error`, or "The agent stopped without handing over the files."), "v3 is unchanged."
    on an update, **Retry**, **Open agent**, and **Delete** when there are no files.
  - *Needs a project*: when `artifacts.refresh` answers `needs_project` (the artifact has no
    project), "Run the agent in" (a project select) with Update / Retry and Cancel, inline.
- **New artifact dialog** (`Dialogs.tsx`, 560px). Artifacts are mostly made in oIDE, so it always
  opens on **creating** one (below); importing is the secondary path. Under the form, past a
  divider, "Already have one? Import it from" with two quiet ghost buttons, **A claude.ai or Figma
  link** and **Files**. They open the import, with the description "Bring in a design, doc or
  whiteboard you already have, from claude.ai, Figma or files.", an **Import from** radio group (the
  shared `SegmentedControl`: roving tabindex, arrow keys, Home / End): **A claude.ai or Figma link** | **Files**,
  and **Create a new one instead** (chevron) in the same place to go back. Moving between creating
  and importing puts focus on the first field of the other form. A drop on the dialog (or the grid)
  opens the Files import, except a drop of nothing but images (screenshots): that opens **New design**
  with them attached to Start from (`onlyImages`; on the grid the overlay says "Drop files to make an
  artifact of them, or screenshots to start a design"). Each use starts on creating, with Project and "Where it lives" reset from
  the scope. The primary button stays disabled until the choice can go, with the reason beside it
  as its `aria-describedby`; focus starts on Title; Ctrl/Cmd+Enter in any field submits (not from the
  Sketch dialog, a portal); Esc, × and Cancel close, but with a description, image or sketch in Start
  from (even hidden, after Kind moved off Design) they first ask **Discard this design brief?** ("The
  description and the image are not kept, and can't be brought back.", **Keep editing** / **Discard**),
  so a brief is never cleared without a question. A press on the scrim
  closes it only while the form is untouched (no link, title or kind typed or chosen, no files
  picked or dropped, nothing described or attached in Start from, Project and "Where it lives" still the defaults; moving to an import alone
  doesn't count) and never while a create is in flight, so a stray click does not throw away what
  was entered.
  - *Create* (the default): Title (required, except for a design with something in Start from: then
    "Title (optional with a description or an image)", its placeholder the title it will get), Kind
    (Design / Doc / Whiteboard / Board). **Create**. Reason "Give it a title first." (a design: "Give it
    a title, or describe it or add an image first.").
  - *Start from* (Kind Design only; a fieldset "Start from (optional)" under Kind): **Describe it**
    (textarea, 3 rows, at most 10,000 characters, hint "Paste or drop a screenshot, add an image or
    sketch the layout. With any of these, Create starts the design's agent with them; the images stay
    in the design, under references/.", and "Ctrl+Enter creates." / "⌘ Enter creates." under it), the
    attachment tray, and two dashed pills, **Add image** (the native picker) and **Sketch** (the shared
    `SketchButton`, telemetry surface `new_artifact`). Start from takes images only
    (`useAttachments({ imagesOnly: true })`): another file, picked or pasted, is refused with "<name> is
    not an image: only screenshots, mock-ups and sketches can be attached here." While Design is chosen, a
    paste of images anywhere in the dialog attaches here, and so does a drop of images only, also on
    another kind or on an empty Files import (it switches to Design; the overlay says "Drop images to
    start a design from them, other files to import them"); a drop with any other file, or images onto
    files already chosen for an import, opens the Files import as before. The limits are `ATTACHMENT_LIMITS` (as every prompt input).
    While an image is still being read, Create is off with "Attaching…", so it is never left out. With a description or an attachment, **Create** makes the design (`artifacts.create` with
    `from: 'reference'`, or `'sketch'` when a sketch is attached; with no title, titled by
    `derivedDesignTitle`: the description's first clause, "A pricing page: three plans…" → "A pricing
    page", cut at a word under 60 characters, else "Design from <first image's name>"), keeps every
    image and sketch in it under `references/` (`artifacts.writeFiles`, version 2 "Kept the reference
    image(s)", `referencePaths`: safe, unique names) so later conversations and the Files panel still
    have them, and starts its agent
    (`artifacts.startAgent` with the brief and the attachments, `startDesign.ts`); the dialog closes
    and the design opens on its Agent panel with that conversation selected (`openArtifactAgent`,
    after the list reloads). The brief (`referenceBrief` in `model.ts`) puts the description first,
    then what the images are: a sketch is a wireframe whose layout to follow (not its hand-drawn look),
    another image a reference to follow in a design of its own (no logos or brand assets); once the
    images are kept, `referencesNote` adds their paths and asks the agent to leave `references/` as it
    is and not use those files in the pages. If they cannot be kept, a toast says so and the agent
    still starts with them. The agent
    runs in a project, so with Start from filled and "No project" the reason is "Choose a project: the
    design's agent runs in one." If the agent cannot start, the design is still made and opened, and a
    toast says why. Without Start from, Create works as before (no agent). Switching Kind away keeps
    what is in Start from (hidden) and does not send it.
  - *Import from a claude.ai or Figma link*: "Link" (mono, placeholder "https://claude.ai/… or
    https://www.figma.com/design/…") checked live with `classifyDesignLink` (reason inline, `role="alert"`,
    `aria-invalid`; a half-typed link waits for blur; a Figma file without a frame says "Copy a link
    to a frame: right-click it › Copy link."), hint "An agent opens the link with your
    Claude Code CLI and copies its files here. You can follow it on the Agents screen; the artifact fills in
    when it's done." (for a Figma frame: "An agent reads the frame with the Figma connector of your
    Claude Code CLI and writes it as a design here, with the frame's screenshot and variables. You can
    follow it on the Agents screen."), Title (optional, "Uses the artifact's own title" / "Uses the frame's
    name"), Kind (Detect, Design, Doc, Whiteboard; a Figma frame is always Design, the select is
    disabled and `kind: 'design'` is sent). Project is required (no "No project"; hint "The agent runs in this project.").
    **Retrieve**. Reasons: "Paste a claude.ai or Figma link first.", "Fix the link first.", "Choose the
    project the agent runs in.", "Add a project first: the agent runs in one.", and for a Figma frame
    "Checking the Figma connector first…" / "Connect Figma in Claude Code first, or retrieve anyway."
    **Figma connector check** (ADR 0047 amendment): once a Figma frame link is in the field, the
    dialog asks main (`artifacts.figmaConnector`) whether the user's CLI has a Figma MCP server, before
    any agent starts. Under the link: "Checking the Figma connector of your Claude Code CLI…" (spinner),
    then "Figma connector found (claude.ai Figma)." or a panel (`role="alert"`) with what is wrong and
    the fix: *missing* ("Figma isn't connected to your Claude Code CLI…": connect Figma in claude.ai ›
    Settings › Connectors, or `claude mcp add --transport http figma https://mcp.figma.com/mcp` then
    `/mcp` to sign in), *needs-auth* ("<server> is added … but isn't signed in": `/mcp`), *failed*
    ("… didn't answer": the Figma desktop app's server, or `/mcp`); buttons **Check again** (asks the
    CLI again, `refresh`), **claude.ai connectors** (missing only) and **Claude Code MCP guide** (system
    browser), and **Retrieve anyway** (goes on without it; editing the link asks again). A check that
    cannot answer (no CLI, a timeout, an error) shows nothing and never blocks Retrieve.
  - *Import from files*: a dashed zone with **Choose files…**, **Choose a folder…** and "or drop
    files here" (the whole dialog takes a drop, and a drop elsewhere switches to Files); the chosen
    files listed by name (mono, 132px scroll, a Remove button each, count in a live region); refused
    drops as alert lines; **Opens on** (a select) when a design has several pages; Title (optional),
    Kind ("Detect (Design)" from the names, `kindFromFiles`), **Came from** (optional claude.ai or Figma link,
    checked like the link field). **Import**. Reasons: "Choose or drop files first.", "Fix the link
    it came from, or clear it.", and for dropped images alone "Add a page or another file too, or use
    Choose files… for images: a drop doesn't give oIDE an image's file path."
    In **web mode** the buttons are **Files from this device…** (the browser's own file picker, several files, images
    too; `deviceFiles.ts`), **Files on the server…** and **Server folder…**. A device file that cannot go is refused at once
    with its reason: over 10 MB, over 32 MB together, more files than an artifact can have, a name an artifact cannot hold or
    one already chosen. Files of both kinds can go into one import. On a phone the fields are in one column.
  - Shared, at the bottom: Project and "Where it lives" ("In the project's repo", `.oide/artifacts/`,
    needs a project; or "Personal"). Default: the repo for a new artifact with a project, Personal
    for an import, until the user picks.
- **Open (Viewer.tsx)**: the shared header (below): back button, title, "Kind · project · in the repo · vN"
  ("personal" for a Personal artifact of a project; just "Personal" with no project; plus
  "· 9 files" for several files, "no files yet" at version 0), Unsaved changes badge, Save, and a
  "More actions" menu (Rename, **Move to repository…** or **Move to Personal…** (below), Delete; for a whiteboard, **Turn into a design…** first; a design first lists
  **Export**: Export PNG at the Preview's size, Export PNG at 2×, Export full page PNG, Export PDF, Copy as image,
  Save files to a folder…, of the page the Preview shows (named in the items: "Export bold PNG"); in web mode,
  when the server has a headless Chromium, Download PNG, Download PNG at 2×, Download full page PNG and
  Download PDF; then, on the desktop only, **Export video…** (below); see Data flow).
- **Export video…** (last of a design's Export items, desktop only: never in web mode, never for a doc, a
  whiteboard, a board or a design with no files; never disabled while an image export runs, so a second video can
  start). It opens `ExportVideoDialog.tsx` (Dialog, 560 px), a fresh form each time, for the page Preview shows
  (`exportPageOf`, named in the description): **Goal** (textarea, required, 1000-character counter, placeholder
  "Give a rundown of all the features the app has"), **Length** (15 s / 30 s / 60 s / 90 s, default 30 s),
  **Format** (16:9 landscape / 9:16 vertical / 1:1 square, default 16:9) and a **Voice-over** switch (off). On, it
  shows `VoicePicker.tsx`: a radio group of every `VIDEO_VOICES` voice (label, accent · gender; arrow keys, Home
  and End move the selection, wrapping) with a Play/Stop button per row ("Play a sample of Heart"), then **Pace**
  (Slower / Normal / Faster = 0.9 / 1 / 1.1) and the hint "A natural voice made on this computer with the
  open-source Kokoro model. The first export downloads the voice model (about 90 MB)." (the `q8` weights,
  [video-voices](video-voices.md)). Play plays the bundled `assets/voice-samples/<id>.ogg` (`import.meta.glob`,
  so it works offline under `media-src 'self'`); one sample at a time, another Play or Stop stops it, and closing
  the dialog stops it. The last voice and pace are kept in localStorage (`videoVoicePrefs.ts`,
  `oide.design.videoVoice`) and preselected next time; the switch is not remembered. A note says an agent on the
  Agents screen writes a Remotion project and renders it on this computer, that replies make new takes, to archive it
  when done, that it installs Remotion with npm and may ask for permissions, and that Remotion's licence applies.
  **Make video** (off until the goal has text) hands `{ goal, durationSec, voice: null | { id, speed }, aspect,
  page? }` to the Viewer: with unsaved edits it first asks "Export without your unsaved changes?" (Cancel keeps the
  form, **Export vN**, **Save and export**), then `exportVideo` (`exportDesign.ts`) sends `artifacts.exportVideo`.
  The dialog shows "Starting…" while main's folder dialog is up and closes once the agent started (a closed folder
  dialog leaves it open, saying nothing). A design without an open project (a Personal one): main answers
  `needs_project`, and the form, kept as it was and without an error toast, shows **Run the agent under** (the open
  projects, the first preselected; "Add a project first" when there is none); Make video then sends that
  `projectId`. The toast "Video of <title> started on the Agents screen" has **Open** (the
  agent's Focus). The design stays open. See [video-export](video-export.md).
- **Take toasts** (app-wide, `connectVideoTakeToasts` in `boot.ts`): when an agent summary's `videoExport.takes`
  grows, "Take 2 of <title> saved" with **Show in folder** (`artifacts.revealExport` with that take's path) and
  **Open** (the agent's Focus); when `lastFailure` changes, a sticky error toast "The video of <title> failed:
  <reason>" with **Open** (the next take retires it). Takes already saved when the agents list loads are not
  toasted.
- **Move to repository…** / **Move to Personal…** (More actions of the Viewer and the BoardViewer, after
  Rename; `move.ts`): one item, worded by where the artifact lives now. Not offered on a linked artifact
  with no files yet (version 0, retrieval not done); disabled, with the reason as its tooltip, while it is
  retrieved or one of its agents is working (queued, starting, running, waiting for a permission: main's
  `WORKING`). It opens `MoveArtifactDialog` (`Dialogs.tsx`):
  - To the repository, "Move <title> to the repository?": shared with the team once committed, every
    version moves with it, its history and the board cards that link it stay; "It moves to
    `.oide/artifacts/<slug>/` in <project>". With no project, a **Project** picker (the New artifact
    dialog's `Select`, "Choose a project" first) and **Move** stays disabled with "Pick the project whose
    repository it moves into." beside it (`aria-describedby`).
  - To Personal, "Move <title> to Personal?": kept in oIDE on this computer only; "It leaves
    `.oide/artifacts/<slug>/` in <project>. The folder's removal shows in Source Control until you commit
    it; copies already committed stay in git history."
  - **Move** → `artifacts.move({ id, location, projectId? })`. While it runs: "Moving…", Cancel, Esc and
    the scrim wait. A refusal (busy, a design-rules refusal) shows inline (`ipcErrorMessage`) and the dialog
    stays open.
  - Done: the open view takes the new meta at once (and the `artifacts.changed` `moved` event reloads it),
    so the header, the grid card ("Design · oide · in the repo"), the details pane's origin, the Agent
    panel's uncommitted-work line (repo only) and the design rules picker's repo-docs-only list follow
    without reopening. To the repository the toast "Moved <title> to .oide/artifacts/<slug>/ in
    <project>. Commit it to share it with your team." has **Commit** (`commitArtifact` in
    `components/ArtifactCommit.tsx`: `artifacts.commit`, the folder and nothing else); to Personal it says
    "The removal of .oide/artifacts/<slug>/ waits in Source Control until you commit it."
- **Turn into a design…** (whiteboards, More actions): a new design in the whiteboard's project and
  location, titled "<whiteboard> design" (`artifacts.create` with `from: 'whiteboard'`), its agent
  started with the saved whiteboard rendered as a PNG (`whiteboardPng.ts`, a lazy chunk: Excalidraw
  `exportToBlob` on the whiteboard's own background, light theme, fitted to the attachment limits as
  Sketch exports) and a brief (`whiteboardBrief`) that names the whiteboard's id, asks the agent to
  read it with `artifacts_read` for its exact text, and to treat it as a wireframe. The design then
  opens on its Agent panel. Off, with the reason as its tooltip, while the whiteboard has unsaved
  edits ("Save the whiteboard first: the design's agent reads the saved version."), when it has no
  project (the agent runs in one) or no saved version; an empty whiteboard says "The whiteboard is
  empty: draw the layout first." in a toast. Below it, left to right: the **Agent panel** (`AgentPanel.tsx`, below), the
  Files panel when there are several files, and one content pane (a `<main>`). The pane's toolbar
  has a **View** switch, the shared `SegmentedControl` (a radio group: roving tabindex, arrow keys,
  Home / End): docs **Preview | Code | History | Compare**, designs **Preview | Canvas | Code | History | Compare** (Canvas, below), whiteboards **Board | History | Compare** (extension types have no History); and,
  on Preview of a doc or design, the **Comment** toggle (point and comment, below). On Preview of a
  doc with three headings or more, an **Outline** menu button right after the View switch
  (`DocOutline.tsx`, the shared `Menu`): the doc's headings in order, indented by level (the top level
  in bold), each scrolling the Preview to its heading (smooth unless reduced motion) and putting focus
  on it; a pick reports `doc_outline_jump` (how many headings the doc has, as a bucket). Headings carry
  stable ids for this (`lib/markdown.ts`: `oide-h-` and the GitHub-style slug of their text, `-1`,
  `-2` … on a repeat; `docHeadings` lists the same ids from the source), and a link to `#heading` in a
  doc scrolls to it. A doc's Preview, and card bodies, render tables in a box that is never wider than
  the Preview: columns share the width (text breaks between words, inline code at the break points
  `lib/markdown.ts` adds after `/` and `_` and before `.`, so a path wraps instead of widening its
  cell; none in code holding an `rgb()` / `hsl()` value, which would lose its colour swatch); a table that still does not fit scrolls sideways in its own box, never the page; a long one
  scrolls in a box at most 70% of the window high with its header row sticky; tables of four rows or
  more have light zebra rows. Inline code outside tables wraps anywhere if it must; fenced code keeps
  its lines and scrolls (`artifacts.css`). On Preview of a
  design (not docs, whiteboards, boards or extension types) a **Size** switch, the same radio group:
  **Fit** (the pane's width, as before), **Desktop 1440**, **Tablet 768**, **Mobile 390**, **Custom**
  (a field: a width, "1440", or width × height, "375×667" or "375x667", each 240-2560 px; Enter or
  leaving the field sets it, Esc puts it back, anything else is marked invalid and not used; 1280 until
  typed), then **Landscape** (a toggle, `aria-pressed`, off at Fit: the device turned, the page laid
  out at its height: Mobile 844, Tablet 1024, Desktop 900, Custom its height or, with none typed, the
  nearest device class's as a Canvas frame's), then the width the page is laid out at ("390 px"; at
  Fit the pane's width). **Shortcuts** (rebindable, not while typing): **0** Fit, **1** Desktop, **2**
  Tablet, **3** Mobile, **4** Custom, **Shift+R** Landscape (`artifacts.sizeFit` … `artifacts.sizeLandscape`),
  on a design's Preview and in Compare. A fixed size renders the
  `DesignFrame` (`Preview.tsx`) at that CSS width and the pane's height, centred; when the pane is
  narrower it is scaled down with a CSS transform (never wider than the pane, its CSS height grown
  so it still fills the pane) and a "Scaled to 62%" note shows (`frameFit` in `model.ts`). The
  choice (size, Custom width and height, Landscape) is kept per artifact on this computer like the
  Canvas layout (`previewSizeStore.ts`, localStorage `oide.design.previewSize`, parsed field by field
  on read, at most 200 designs; Fit at first), so it survives Code and back and a restart; each change
  reports `artifact_preview_size`. Code is the
  Monaco editor as before (Save, Ctrl/Cmd+S, dirty tracking, conflict banners); Preview renders a
  doc's draft live, and a design's unsaved edits live too (below: a moment after typing stops, no Save). A doc or design opens on the last choice of
  Preview or Code (in memory, `feedbackStore.ts`, Preview at first), on Code when unsaved edits come
  back, and on Preview for an extension artifact type (its own viewer). Unsaved entry edits are kept in `draftStore.ts` (a module-level zustand store keyed by
  artifact id: base version and content, baseline, the entry file, draft; in memory only), so leaving
  the screen from the rail, Ctrl+K or a toast does not lose them. The store also remembers which
  artifact's Viewer was open when the screen was left (`lastOpenId`, taken from the Viewer actually
  rendered, so a route change while one is open never records an artifact the user didn't see; any
  close forgets it). Back on Artifacts the Viewer
  reopens once, on the route's artifact when it has a draft, or (the rail and Ctrl+K carry no
  artifact) on that remembered one; there is no "most recent draft" fallback, so the grid stays
  browsable. Back to the grid with unsaved edits asks **Keep editing / Keep as draft / Discard**:
  Keep as draft closes the Viewer, leaves the draft in the store and forgets `lastOpenId` (so the
  screen does not reopen it); grid cards with a draft show an **Unsaved** badge, which is the way
  back (the card opens the Viewer with the draft). Save, Use theirs and Discard clear the draft, and
  so does deleting the artifact or finding it gone from the list; that clean-up runs only after a
  list load succeeded, so a failed `artifacts.list` never deletes drafts (and the resume waits for
  the next good load). If an agent saved a newer version meanwhile, the restored draft goes through
  the usual conflict banner (Keep mine / Use theirs). If an agent changed the artifact's entry
  file meanwhile, the draft (text of the old file) is dropped with a warning toast instead of being
  shown as the new entry's text and saved to the wrong file, both when the screen resumes it and when
  the user reopens it from its card. After Keep as draft, coming back to the screen on a route that
  names the artifact (a chip, a toast action) reopens it with the draft; while the grid is already
  showing, such a route only selects it, and opening the card (double-click or Enter) shows the draft. The screen subscribes to the draft ids
  only (`draftIdsKey`), not to the draft text, so typing does not re-render it. Unsaved edits to a
  non-entry file in the Files panel are not kept. Editors are lazy chunks:

  | Kind | Code | Preview |
  | --- | --- | --- |
  | Doc | Monaco (Markdown, word wrap) | Rendered Markdown of the draft, live as you type |
  | Design | Monaco (HTML, or JavaScript when `meta.entry` is `App.jsx`; the entry's language otherwise) | Sandboxed preview of the **unsaved edits**, live: about 400 ms after typing stops the frame reloads on them, where it was scrolled to ("Previewing your unsaved changes."); the saved version when there are none. Comment is off on a draft preview (pins point at saved elements); Select and Check work |
  | Whiteboard | (Board) Embedded Excalidraw (`WhiteboardEditor.tsx`), dark theme on the oIDE tokens | (the board is the view) |

  Monaco reuses the Files screen setup (`screens/Files/monaco/setup.ts`: local package, `oide-dark`
  theme, inlined editor worker) through a dynamic import, so the Artifacts chunk stays small.
  Ctrl/Cmd+S saves in every editor. Plain keys typed in an editor stay there (`keepKeysInEditor`):
  Monaco types through an EditContext element and Excalidraw through its canvas, which the keymap
  does not see as editable, so J / K / N / Esc would otherwise also run app shortcuts.
  `SourceEditor` writes its `value` prop into the model only when the value came from elsewhere
  (another version, Discard). A value it reported itself through `onChange` is an echo and stays out,
  even when it is behind the model. The sync is a layout effect. EditContext `textupdate` events render at
  React's default priority, so a key could land between a render and a passive effect. Writing that
  render's stale value back then dropped keys mid-typing (the macOS E2E lost "with **jitter**.").
  With no files yet (version 0), and for a broken import, the retrieval block (or the fix panel)
  stands in for the Agent panel, the View switch, the editors and Save.
- **Files panel** (`FilesPanel.tsx`, open view, when `fileCount > 1`): a 232px `nav` "Files" left of
  the editors: a compact tree (folders first, then files, sorted; 12px indent per level; JetBrains
  Mono), the open file `aria-current`, the entry marked with an accent "Opens on" badge, size in the
  tooltip. Selecting the entry shows the tabs and editors above. Selecting another file replaces
  them (the View switch hides):
  - a text file opens in Monaco (language by extension, `languageForPath`), with a design's
    preview beside it; Save writes it (below); switching away from unsaved edits asks "Discard your
    changes?";
  - an image shows inline (an `<img>` with a data: URL from `artifacts.readFile`; the renderer CSP
    allows `data:` images but not the `oide-artifact:` scheme); other binary files say they can't be
    shown;
  - a design's other HTML pages offer **Open on this page** (disabled with "Save your changes first."
    while anything is unsaved).
- **Broken import** (`FixImportPanel.tsx`, in the detail pane and, full width, in the open view in
  place of the tabs and editors): heading "This import has no content", "An older oIDE saved only
  the link. An agent can retrieve the files with your Claude Code CLI, or you can choose files you
  downloaded.", **Retrieve with an agent** (`artifacts.refresh`; "Retry with an agent" after a
  failure, with the reason; not offered for an old chat link, which can't be retrieved), **Choose
  files…** and **Delete**. While the retrieval runs the retrieval block shows in its place. In the
  open view the first action has focus.
- **Agent panel** (`AgentPanel.tsx`, open view, left of the content; a `ResizableAside`, panel
  `artifacts.agent`: 400px default, 320 to 720, width saved in `settings.ui.panelWidths`). Heading
  "Agent" and an icon button **Hide the agent panel** (chevron); hidden, it is a 40px strip with
  **Show the agent panel**, the agent's status dot and the number of unsent comments (the choice is
  kept in memory for every artifact). The artifact's agent is the newest live summary in the agents
  store whose `artifactId` is this artifact (`artifactAgentOf` in `model.ts`; archived ones never).
  - <a id="design-rules"></a>*Design rules* (designs only, `DesignRules.tsx`): a row under the header in every
    state of the panel (a group named "Design rules") with a chip: **Follows design-system.md** (the doc's
    title for a doc) with a muted "· default" tag when it comes from Settings › Projects, "No design rules"
    ("· default off" when None turned the project's default off), or amber "Can't read …" when the doc was
    deleted or the file moved, with the reason as visible text on a line under the row and **Choose other
    rules…** (the picker) after it. The chip is a button while it can be read: it opens the rules (a doc in
    Artifacts, open; a project file in Files from the project's folder; `designRulesOpener`). The file name, not the path, keeps it on one line at
    the panel's 400px default. `?artifact=<id>&click=Change%20design%20rules` opens the picker in `dev:web`. **Change…** opens the picker
    (a dialog: a filter, **Use the project default** when the project has one, **None**, then **Docs** (every
    doc artifact, the project's first; for a repo design only the project's repo docs, with a note that
    teammates get the choice through git) and **Project files** (the project's Markdown files, `.md` / `.mdx` /
    `.markdown`, tracked and untracked, from `artifacts.designRulesOptions`); the current choice is pressed).
    Under None, **Write them from the project…** (with a line under it saying what it does) calls
    `artifacts.writeDesignRules`: main creates a doc "Design rules" in the project's repo location, makes it the
    project's default and starts its doc agent with a fixed goal (read the Tailwind config, CSS custom
    properties, theme files and shared UI components; write colours with names and hex values, type, spacing,
    radii, shadows and the main components, each with the file it came from, and nothing it did not find). The
    design then follows the default, the picker closes, and a toast offers **Open** (the doc with its agent).
    It is disabled with the reason as that line when the design has no project ("This design belongs to no
    project…") or the project is not trusted (its default lives in `.oide/config.json`). Settings › Projects'
    picker has the same action ([artifacts › Design rules](artifacts.md#write-them-from-the-project)).
    **None** (shown while something applies) turns the rules off for this design, also the project's
    default. A choice is saved at once (`artifacts.setDesignRules`) and reaches the agent from its next
    launch: the contract has it read the rules first and follow them ([artifacts › Design rules](artifacts.md#design-rules)).
  - *No agent yet*: "Tell an agent what to change. It can edit, add and delete this artifact's
    files; each change is a new version you can compare or restore." and a hint to use Comment;
    **Permission mode**, **Model preset** (Claude Code only), **Model** and **Effort** selects (defaults as Spawn picks them: the
    project's Spawn default mode from `settings.forProject`, else Settings' default mode, else Auto;
    the project's focus preset (`presetId`), else the default one, and its lead, family aliases resolved through Settings ›
    Models › Model versions; a custom-model preset falls back to Opus). **Model preset** lists the presets
    (`presetsOf`) the CLI can run (`availableStrategies`: no Routed preset without `--agents`) with a one-line
    `strategySummary` under it ("Orchestrator Opus (High) · subagents routed Haiku / Sonnet / Opus"); picking a
    preset takes its lead too, picking a Model changes only the lead and keeps its subagents
    ([artifacts › Model preset](artifacts.md#model-preset)). Hidden for Codex and Antigravity; a composer ("What should
    change?", Enter sends, Shift+Enter a new line, paste / drop / Attach file / **Sketch**, see
    [Sketch](#sketch) below, and **Attach artifact**: an icon button that opens the shared
    `ArtifactPicker` over the project's artifacts, this one and those already picked left out, at most 10).
    Each picked artifact is a removable chip in the tray above the textarea; with chips the text may be
    empty ("See the attached artifacts." is sent). They go as `artifacts.startAgent`'s `context`, so the
    agent's first message lists them with how to read them. A loose artifact (no project) shows no
    Attach artifact. Sending starts the
    agent. `needs_project` shows "Run the agent under" (a project select) with Start and Cancel,
    inline; `busy` (the artifact has 3 live conversations, or is being retrieved) reloads the agents
    list and toasts main's reason with "Your message is still here." A started conversation is selected.
    What is typed before sending (text, attachments and their sketch scenes, attached artifacts) is kept per
    artifact in memory (`composerDrafts.ts` › `FirstMessageDraft`): switching artifact or screen and coming
    back restores it; starting the agent keeps only what was not sent (a failed start keeps it all).
  - *Conversation switcher* (a row under the header while the artifact has live conversations; up to 3 at
    once, [artifacts](artifacts.md#several-conversations-at-once)): an ARIA tablist of the live ones,
    oldest at the left, each with its title and status dot, and the needs-you mark ("!") on one that waits
    for a permission or an answer while not selected; ← / → / Home / End on the tabs and Ctrl/Cmd+Alt+← / →
    anywhere in the view switch (named in the tooltips). Then the selected one's menu (⋯) with **End
    conversation** (archived to History, after "Stop it and end the conversation?" when it works; toast
    `Ended "<title>". It is in History` with Undo, which brings it back as a live tab; never "Archived" or
    "the Wall"; `endArtifactConversation` in `stores/archive.ts`) and **New conversation** (plus icon: a
    "New conversation" tab with the first-message composer while the others keep going; disabled at the
    cap, its tooltip naming one to end). The selection is kept per artifact (`feedbackStore`) and falls
    back to the newest.
  - *With an agent* (the selected conversation): status (dot and label), **Open in Focus** (icon button).
  - *History* (every state; clock icon, Ctrl/Cmd+Shift+H): the artifact's conversations, live ones at the
    top, newest first, with Compare, Delete; a live one selects its tab, an ended one opens read-only with
    **Continue this conversation** (back as a tab, off at the cap)
    ([artifacts](artifacts.md#history-earlier-conversations)). A settings row: the context ring button (Focus's
    `ContextRingButton`, warn / danger from `agents.contextWarnAt` / `agents.contextSuggestCompactAt`;
    opens Focus's `CompactDialog` → `agents.compact`), **Model** and **Effort** selects (the families
    Spawn offers; efforts gated by the CLI's `effort` / `effort:<level>` features; "Model and effort
    apply from the next message." as their description and tooltip, and a toast after the change;
    an agent on a custom model shows its model name instead), **Permission mode** (Focus's
    `modeChoices`; Bypass is offered when Settings allow it), and **Stop** while it works. Then Focus's own pieces, unchanged: `Transcript`
    (`useTranscriptHistory` / `useFocusHistory`, `buildRows`; a call Auto mode blocked reads **Blocked by Auto mode**,
    its reason when expanded), `Streaming`, `PermissionPrompt`
    pinned above the composer, Focus's `AutoBlockedBanner` there while `summary.autoBlocked` is set and no prompt
    waits ("Auto mode blocked &lt;action&gt;.", **Retry and ask me**: Manual through `agents.setMode` `default`, never
    Bypass, then one message asking for that exact action, which the permission prompt then asks about; the
    **Permission mode** select shows Manual; **Dismiss** hides it for that block; see
    [screen-focus](screen-focus.md#files)), and `Composer` (its `compact` prop gives the text the full width and puts Attach file, Sketch, Attach
    artifact (an icon) and Send on a "Message tools" row beneath it, Send at the right end; Focus keeps one row;
    the panel's new-agent composer before the first message, `StartAgent`, uses the same `COMPACT_COMPOSER` classes,
    with Start the agent at the end of its row;
    its picker ticks several artifacts for one message and never lists the conversation's own
    artifact, `useAgent(agentId)?.artifactId`, which the agent already has; `/compact` asks first;
    Shift+Tab cycles the mode). The panel is a size container, so the
    permission prompt stacks its buttons as it does in a narrow Focus.
- **Design check** (`DesignCheck.tsx`, Preview of a design): **Check** (checklist icon and text) on
  the pane's toolbar, before the Select | Comment tools, asks the frame to run the design checks at its current width
  (`oide-check`; the rules: [artifacts.md](artifacts.md)), the width the Size switch lays the page
  out at, so Mobile (390) finds mobile overflow. Disabled with the reason when main does not serve the preview, and "Checking…" while it
  waits (5 s, then "The preview did not answer." with **Reload and check again**: the frame loads
  again and the check goes once its picker is ready). The **Design check** list sits over the preview's
  top right: "N problems found at W px." (or "No problems found…"; "First 100" when capped), a count
  per rule with its icon, then one row per finding: the rule's icon and the finding in words
  ("Contrast 2.8:1, needs 4.5:1", "Tap target 16×16 px, needs 24×24 px"; never colour alone) and the
  selector. Hovering, focusing or clicking a row outlines its element in the frame and scrolls to it
  (`oide-highlight`). **Add to feedback** turns a row into a pin with the finding as its comment
  (`findingPin`), so **Send N to agent** sends it like any comment; the row then says **Added**.
  **Add all** adds the rest; **Check again** (once a result is in) runs the checks once more with a
  new id (an answer to the earlier one is dropped); the close button clears the outline. **Esc**
  closes the list first (its own keymap scope over the Viewer's), so Esc never leaves the artifact
  while the list is open.
- **Point and comment** (`Comments.tsx`, Preview of a doc or design): **Comment** (C; speech-bubble
  icon and text, `aria-pressed`) on the pane's toolbar. While on, the preview has an accent border,
  a line says what to do, and Esc (or Esc inside the frame) turns it off instead of closing the
  Viewer. A pick opens a small form at that point ("What should change here?", where it points and
  the quoted text above it; **Add** or Ctrl/Cmd+Enter, **Cancel** or Esc). Added comments are
  numbered **pins**:
  - *Design*: the frame draws the numbered markers (the screen sends it the pins of the page it is
    on), so they follow the page at every Size. The form maps the pick's `rect` / `viewport` through
    the frame's scale and centring offset, and a pin made at a fixed Size records its width: the
    message says "(at 390px)" after where it points (nothing at Fit). Disabled, with the reason as its description, when main does not serve the preview (the
    `srcdoc` fallback runs no scripts: the dev mock without a URL) or for a React
    notice: "Comments and Select need the live preview, which the desktop app serves for the saved version."
    Comment alone is also off while the preview shows unsaved edits ("The preview shows your unsaved
    changes. Save them to comment on the page."; C does nothing), and no pins are drawn on that page:
    pins point at the saved version's elements.
    Markers link both ways: a click on a marker's number (the only picker layer that takes clicks;
    the page never gets it) posts `oide-pin-clicked` and opens that comment in the tray (the Agent
    panel opens if collapsed, a Sent group expands, the row scrolls into view, takes focus and is
    marked a moment). Where a tray row points is a button ("Show comment N in the preview"): it
    outlines and scrolls to the element (`oide-highlight`, cleared after 2.5 s), bringing the
    Preview forward on the pin's page first when Code, Canvas or Compare shows (feedbackStore
    `focus`).
    Lost pins: once the page settles (load and 300 ms) the frame reports the pins whose selector
    found nothing (`oide-pins-placed`); their rows say **Element not found on this version.** with
    **Re-pin** and **Remove**. Re-pin brings the Preview forward with Comment on ("Click the element
    comment N should point at now. Esc cancels."): the next pick moves that pin (same number,
    comment and state; no form) and a toast says where it points now.
  - *Doc*: a click on a heading, paragraph, list item, code block, quote, table or image picks it
    (links do not open while commenting); "where" is the nearest heading above ('Under "Limits" ›
    list item'). Picked blocks get an accent outline and their number in the margin
    (`data-oide-pin`, drawn by CSS); a table's go on its outer box (`pinTarget`), since the box that
    scrolls it would clip them. A tray row's where-button scrolls to its block and outlines it a
    moment (`data-oide-flash`, on the same element as its pin).
  - **Feedback** tray (Agent panel, above the composer, only when there are pins): "N comments"
    (resolved ones not counted), then each pin not sent yet: a checkbox (ticked by default, "Send
    comment N"), its number, where, the quoted text, the comment, **Edit** (inline, Save / Cancel)
    and **Remove**. **Send N to agent** (shown while some pin is not sent) sends the ticked ones with
    whatever is typed in the composer as one text message (`buildFeedbackMessage`); with no agent yet
    it starts one with that text.
  - Sent pins stay, marked with the version the view showed and the agent they went to
    (`sent: { version, agentId, at }`), in a collapsed group per version: **Sent · v5 (2)**
    (`aria-expanded`; open, each row has Remove). Their markers stay on the preview. Once that agent
    saves a newer version (a version authored `agent:<id>`, newer and later than the send;
    `pinState` in `model.ts`), the pin leaves the group and asks **Addressed in v6?** with
    **Compare** (the view's Compare on the version it was sent on against the new one: Visual on a
    design), **Resolve** and **Reopen**; with two or more, **Resolve all** above them resolves the group. Resolve hides it behind **Show N resolved** (its marker goes too);
    Reopen (also on a resolved one) puts it back as not sent and ticked, to send again. Someone
    else's version (the user's, another agent's) leaves it as Sent.
  - Pins are kept (`feedbackStore.ts`): in memory per artifact while oIDE runs, and in oIDE's own
    database (`ui_state` key `artifact-pins:<id>`, never the artifact folder) through
    `artifacts.setPins` after every change, read with `artifacts.pins` when the artifact opens
    (`loadPins`, once per session; a write waits for that read so it never overwrites pins not read
    yet). At most 100 pins per artifact (`ARTIFACT_PIN_LIMITS`, main refuses more): a new pin past
    that drops the oldest resolved ones, and with none resolved it is refused with a toast. Text
    limits as the form's: comment 2000 characters, quoted text 300, selector 1000. Deleting the
    artifact deletes its pins (`ArtifactStore.delete`).
- **Select and Design panel** (design Preview only): see [below](#select-and-design-panel); with
  nothing selected the panel shows the design's [Styles](#styles-and-variables).
- **History** (`HistoryView.tsx`): every saved version full size, not in the detail pane's 190 px
  frame. Left, a **Versions** rail (newest first, `versionLabel`, the current one marked "current";
  ↑ / ↓, Home / End move through it); right, the selected version: a design's past version loads its
  read-only snapshot (`DesignFrame` with `pastVersion`, `artifacts.previewUrl { id, version }`,
  [ADR 0048](../../adr/0048-serve-past-artifact-versions-read-only.md)) at the Preview's **Size**, so
  React and multi-file versions render as they looked; a doc renders its Markdown, a whiteboard its
  drawing (`artifacts.readVersion`). It opens on the newest past version. Above it: ‹ › (**Older
  version** / **Newer version**, also `,` / `.`: `artifacts.olderVersion` / `artifacts.newerVersion`),
  the version's label, "Current version" or "current is vN", **Compare with current** (Compare, this
  version → the current one) and **Restore vN** (primary). Restore reads the version's entry text,
  calls `artifacts.restore({ id, version, baseVersion })` (the whole snapshot, every file and its
  entry, as a new version noted "Restored vN"), loads it in the editors as our own save (no "Updated
  by"), toasts "Restored v2 as v5" and selects the new current version. Off while there are unsaved
  edits ("Save or discard your changes first: Restore makes a new version from the past one.").
  **Versions no longer kept** ([ADR 0051](../../adr/0051-artifacts-keep-their-newest-n-versions.md)): the
  rail lists only kept versions (`artifacts.get`'s `versions`). When the oldest of them is past v1
  (`olderVersionsGone`) the rail ends with a quiet line, "Older versions are not kept (**Settings ›
  Artifacts** keeps the newest N)", its link opening Settings on Artifacts & claude.ai. N is
  `settings.artifacts.keepVersions`, at most 200 for a board (`versionsKeptFor`; Keep all says "keeps
  every version from now on"). While every version is still there the line is not shown. A version
  pruned while History is open shows the store's own "v3 of … is no longer kept: …" as a plain note
  (`isNotKeptMessage`), not as an error.
- **Compare**: From / To selects (every kept version, plus "Your unsaved changes" when dirty) over a
  read-only Monaco diff (`VersionDiff.tsx`, same theme as the Review split view) with a "+N −M
  lines" count. Whiteboard JSON is pretty-printed first so the diff is per property. Docs and
  whiteboards have only this diff (boards have their own History, never this view).
  - Between the selects, **⇄ Swap From and To** (`X`, `artifacts.compareSwap`); after them ‹ ›
    (**Both one version older / newer**, `,` / `.`) move both saved sides one version (a draft side
    stays; off at either end, `stepCompareSides`); then **Restore vN** for the side that is a past
    saved version (From first, `restorableSide`), the same restore as History's, after which Compare
    shows what it changed (the replaced version → the new one).
  - The same version on both sides says "Same version on both sides" (no two identical frames or an
    empty diff); two versions with the same text say "These versions are identical". Code diffs only
    the entry file (`readVersion`), so for an artifact of several files an unchanged entry says
    "`index.html` is the same in v1 and v2. Code compares only this file; the artifact's other files
    may still differ" instead, with **Compare as Visual** for a design. The change count and position
    reset whenever the sides change, and each pair gets its own diff editor (Monaco reports a diff only
    when its texts change, and a new pair can have the same texts as the last, after a Restore say).
  - The code diff has a **Diff layout** switch, **Side by side | Inline** (inline by default while the
    Agent panel is open, where room is short; kept while the artifact is open), **Previous change** /
    **Next change** (`[` / `]`, the Review keys `review.prevHunk` / `review.nextHunk`; they wrap and
    reveal the change in the middle) and "N changes" / "Change 2 of 5".
  - **Designs: Visual | Code** (`Compare as` radio group; not extension types, and only with two
    versions or more). A design's Compare opens on **Visual** (`VisualCompare.tsx`): the From and To
    versions as two live `DesignFrame`s, each on its read-only versioned preview URL
    (`artifacts.previewUrl { id, version }`, [ADR 0048](../../adr/0048-serve-past-artifact-versions-read-only.md)),
    so React and multi-file versions render as they looked. Labels say who wrote each ("From v3 · edited
    by you", "To v5 · Retry policy agent", `versionShortLabel`). The page is laid out at the Preview's
    **Size**, and the same Size switch (with Custom, Landscape and the shortcuts) sits in Visual's
    toolbar after Layout, so a size is picked without leaving Compare; the frames never ask "Allow this site?" (the Preview does).
    **Layout: Side by side | Overlay | Opacity | Difference**, remembered for every design across restarts
    (`previewSizeStore.ts`, localStorage `oide.design.compareLayout`). Overlay stacks the two in one box, From left of a draggable
    divider (`role="slider"`, "Overlay divider") and To right of it; with the divider focused ← / →
    move it by 5%, Home / End to the edges. **Opacity** (onion skin) draws To over From at the **To
    opacity** slider's value (50% at first). **Difference** draws To over From with
    `mix-blend-mode: difference`: what is the same turns black and what changed stays lit, so a 2 px
    spacing change shows as a bright edge. In the three stacked layouts, holding **H**
    (`artifacts.compareFlip`) or the **Hold to flip** button shows From alone ("Showing From only:
    …") until released. Switching layout keeps the same frames (no reload).
    **Synced scroll**: scrolling one frame scrolls the other to the same offset in CSS pixels (the
    picker script's `oide-scroll` / `oide-scroll-to`, see [Data flow](#data-flow)); a frame that
    (re)loads joins at the last offset.
  - **Code** is the diff above. "Your unsaved changes" is offered only in Code (Visual compares
    saved versions): Compare opened on a draft (the conflict banner's Compare) opens on Code, and switching
    to Visual with a draft side compares that version with the latest instead.
  - Every "Compare" / "See changes" click (History's "Compare versions", the conflict and "Updated
    by" banners, a History conversation's Compare, "Wrote v12–v15") opens Compare afresh, so a
    design's opens on Visual even when Code was showing.
  - **A side no longer kept** (pruned by a later save, [ADR 0051](../../adr/0051-artifacts-keep-their-newest-n-versions.md);
    `goneCompareSides`): Visual and Code both offer only kept versions; the gone side stays in its select
    as a disabled "v3 · no longer kept" so the select tells the truth, it is never read, and the pane
    says "v3 is no longer kept: oIDE keeps the newest N versions of each artifact. Pick a kept version in
    From and To." (no Restore for it). A `readVersion` refused with the store's "no longer kept" (pruned
    after the list was read) shows that message the same way, not as an error.
  - Comment pins never ask for a past snapshot: a pin's `sent.version` is only its "Sent · v5" label, and
    pins always show on the current version, so a pruned version changes nothing for them.
  - Telemetry: `artifact_compare_layout` and `artifact_version_restored` ([telemetry.md](telemetry.md)).

### Select and Design panel

A Figma-style inspector for designs, whose fields edit an HTML design directly ([Direct edits](#direct-edits-design-panel) below).

- **Tool switch** (`PreviewToolSwitch`, `Comments.tsx`): **Select (V) | Comment (C)** on the Preview
  toolbar, a group of two `aria-pressed` toggles with their key (`aria-keyshortcuts`). Select is offered
  for designs only (a doc has Comment alone). At most one tool is on: turning one on turns the other
  off; a click on the tool that is on, Esc (in the screen or inside the frame), or leaving Preview
  returns to the plain preview. With Select on and something selected (one element or several), the
  first Esc only **clears the selection** (Select stays on and the Design panel shows Styles; the
  frame posts `oide-deselected`, the screen's own Esc sends `oide-select-clear`) and the next Esc
  leaves Select. A click on the empty page (the body itself, or below it) clears it too (so a click no
  longer selects `body`; Shift+Enter from an element still reaches it), as does a
  click on the empty Canvas; the same holds in [Canvas](#canvas) for its frames. V and C are keymap actions (`artifacts.selectTool`,
  `artifacts.commentTool`, rebindable; not while typing); pressed inside the frame while a tool is on,
  the picker posts `oide-tool`. Both need the live preview main serves (disabled with the reason
  otherwise).
- **In the frame** (the picker, [artifacts.md](artifacts.md)): hover outlines the element; a click
  selects it (accent box, and a size label "320 × 48" under it; above it when there is no room).
  Enter selects the first child, Shift+Enter the parent, Tab / Shift+Tab the next / previous sibling
  (Tab is left to the browser when there is no sibling, so focus can still leave the frame). With a
  selection, holding **Alt** over another element draws red distance lines with their px values
  (gaps when the two are apart, insets when one holds the other) until Alt is released. Measuring needs a
  mouse and a keyboard: it has no touch counterpart.
- **Design panel** (`DesignPanel.tsx`, a `ResizableAside` right of the preview, panel id
  `artifacts.design`, 280px by default, 240-520): shown while Select is on. Empty, it says what to do
  and shows the design's **Styles** ([below](#styles-and-variables)).
  With a selection: the ancestors as a breadcrumb (`nav` "Ancestors", each a button that selects that
  ancestor, the selection last with `aria-current`), then the selection (its selector and text) as a
  focusable group where Enter, Shift+Enter, Tab and Shift+Tab move the selection as in the frame.
  Sections (editable, see [Direct edits](#direct-edits-design-panel); the read-only form is what the panel shows without the edit wiring): **Layout** (W, H, display, position, flex direction / wrap, justify, align, gap,
  grid columns / rows, and margin › border › padding › content as a box diagram, `role="img"` with the
  numbers in its label), **Text** (when the element has text: font, size, weight, line height, letter
  spacing, align, colour), **Fill** (background colour, gradient), **Stroke** (width, style, colour),
  **Radius**, **Effects** (box shadow), **Opacity**; while Alt measures, **Distance** (the element measured to and the px up / right / down / left) comes first, under the selection.
  Colours show a swatch and hex (`designInspect.ts` `cssHex`; the swatch is painted from the parsed hex
  only, never from the frame's string, so a value can never load anything). **Copy CSS** (a comment
  naming the selector, then the non-default declarations, colours in hex) and **Copy as Tailwind** (the
  closest default-theme classes: spacing scale, `text-2xl`, `font-semibold`, `leading-8`, `rounded-xl`,
  arbitrary values such as `w-[640px]` or `text-[#7AA2F7]` otherwise; best effort) write to the clipboard.
- Coordinates: the frame draws every overlay itself in its own CSS pixels and W / H come from the
  element's box, so they hold at every preview size (the sizes card maps the frame's coordinates through
  its scale for anything the screen draws over it).
- Telemetry: `design_select_used` (`action`: select, measure, copy_css, copy_tailwind;
  [telemetry.md](telemetry.md)).

### Direct edits (Design panel)

The Design panel's fields change the selected element (select the heading, type 32 in Size, pick a
colour, set Gap to 24) without a prompt: the change shows in the preview at once, Save writes it into
the design's own file as one version. In a React design (`.jsx` / `.tsx`) the edit speaks the
design's own language: in a Tailwind design changing a button's fill swaps its `bg-slate-800` for
`bg-indigo-600` in `App.jsx`, and a size of 30px swaps `text-xl` for `text-3xl` (below).

- **Fields** (`DesignEditor.tsx`, `DesignEditFields.tsx`): **Layout**: W and H with **Fixed / Hug /
  Fill** (`Npx`, `fit-content`, `100%`, or `flex: 1` along a flex parent's direction: the frame reports
  the parent's display and direction and the element's own inline `width` / `height` / `flex`);
  **Auto layout** for flex containers only (direction Horizontal / Vertical, Gap, align and justify as a
  3×3 grid of `aria-pressed` buttons "Align top left"…, Space between, Wrap; writes `flex-direction`,
  `gap`, `align-items`, `justify-content`, `flex-wrap`); a block with children offers **Add auto layout**
  (`display: flex; flex-direction: column`). **Spacing**: margin › padding as a box, one field per side;
  Alt held while applying sets all four (the `margin` / `padding` shorthand). **Text** (font family with
  the page's fonts and system stacks in a datalist, size, weight, line height, letter spacing, align,
  colour; double-click the text in the preview to edit it in place: Enter or a click away commits, Esc
  cancels; for a text-only element **Edit text** or **F2**, in the panel or the preview, does the same
  from the keyboard: the panel posts `oide-edit-text` and focuses the frame). **Fill** (system colour
  picker, hex, opacity %, the page's colours as swatches, Remove), **Stroke** (width, style, colour),
  **Radius** (one value, or per corner with the link toggle), **Effects** (box shadow), **Opacity**
  (%). Colour fields (Text, Fill and Stroke) name the variables that hold their colour and offer the
  design's colour variables (from Styles) as swatches that write `var(--name)`.
  Number fields: arrow keys step 1 (Shift: 10), Enter or leaving applies, Esc puts the value back, and
  dragging on the label scrubs (a live preview while dragging, one edit on release).
- **Changed fields**: a field whose property has a pending edit on the selection gets an accent dot
  before it (Spacing: the side's field is outlined and a "Changed:" row lists the sides). The dot is a
  button, "Font size: changed. Reset to the page's value": it puts that field alone back (a step with a
  `reset` edit: the property is the page's own again and Save drops every edit of it; Undo brings the
  value back), without undoing the edits made after it. A style edit made before a **Duplicate** of
  the element stays (the copy was made with it, as the preview shows) and Save then takes the
  declaration off the original. Unsaved changes count only what Save would
  write (`hasDesignEdits` reads the effective edits): resetting every changed field leaves the design
  clean (Code editable, nothing to save), and Undo makes it unsaved again.
- **Refused values**: a typed value main would refuse (`; { } < >`, `url(`, `!important`) or the
  browser cannot use for that property (`CSS.supports`: `wide` as a width) is not applied; the field
  shows its last good value again and says why under it, naming the rule ("Use a length like 24px,
  1.5rem or 50%."). Typing the same text again is checked again.
- **Several selected** (Shift+click): the Align and distribute section says **Fields edit all N**: a
  change in the style fields (Layout to Opacity), or its Reset, is made on every selected element in
  one step. The fields and their changed marks show the last one selected; Edit text, classes, the
  image and Make a block change it only.
- **Source**: under the selector, where the element is written: `App.jsx:12:5`, or `index.html:14` (the
  line counted in the saved entry page; another page shows its file only). **Show in Code** opens Code
  on that file with the cursor at the element (an HTML start-tag offset, or the JSX line and column);
  it is off, with the reason, while Code has unsaved edits of that page (the line is the saved one).
  **F2** from the panel (not while typing in a field) or the preview edits the text; a Canvas frame
  never edits text in place.
- **Live**: each change is a step of pending edits (`designEdits.ts`, kept per artifact in
  `draftStore.ts` `design` with the version it was made on) and an `oide-apply-style` to the frame (by
  the element's `data-oide-src`, else its selector), which sets inline styles and reports the
  selection again. Each page load gets the pending edits again. **Undo / Redo**: the panel's buttons,
  Ctrl/Cmd+Z and Shift+Ctrl/Cmd+Z in the panel or the preview (inside the frame the picker posts
  `oide-history`); the frame goes back to the previous pending value or the page's own.
- **Dirty like Code**: pending edits show **Unsaved changes**, make **Save** / Ctrl/Cmd+S (also inside
  the frame: `oide-save`) write them, survive leaving the screen (Keep as draft; the grid card shows
  Unsaved and the screen reopens on it), and the close dialog's Discard drops them. Code is read-only
  while they wait, and its notice has **Save**, **Discard** (with Undo discard) and **Show in Design
  panel** (Preview with Select on); the fields are read-only (with the reason) while Code has unsaved edits, since the
  frame then shows the draft, whose offsets are not the saved file's. Save calls
  `artifacts.applyDesignEdits { id, baseVersion, edits }` ([artifacts.md](artifacts.md#direct-edits)):
  one version, noted "Edited in the Design panel: N changes", then the [variable edits](#styles-and-variables)
  as another. An edit main refuses is never dropped: it stays as a request for the agent with why
  (`refused`: its element moved, its file is gone, it is written as code, …), every one named in a
  toast and listed in the panel; one whose element moved is then named by its selector. When someone else saves meanwhile, the conflict banner appears (for
  Design panel edits any new version is one): **Keep mine** writes the edits on the version they were
  made on over the new one (`over`), **Use theirs** drops them.
- **The pending bar** (`DesignPanel.tsx` `PendingBar`): its summary names both kinds, "3 to save · 2
  for the agent", and opens the list of pending changes grouped by element (`editGroups`), in the
  words of the agent request (`editWords`), each marked *to save* or *for the agent* (and *Not saved:
  why* after a refusal). Clicking an element selects it in the frame (`oide-select-node` by its
  source; one without a source is outlined with `oide-highlight`; one on another page says so); ×
  takes one change back (`withoutEdit`: a property with its earlier values; an inserted, duplicated
  or grouped element with the edits of it), the frame showing the page's own value again (a structural
  one reloads the page). **Discard** puts the frame back and drops every pending change, requests
  included, with a toast whose **Undo discard** brings them back (`designDrafts.ts`
  `discardDesignDrafts`: the page loads again and plays them; edits made since stay after them).
  Brought back on a version saved over since, they wait on the conflict banner (Keep mine / Use theirs).
  The banner's **Use theirs** drops the field edits the same way (with Undo discard) and keeps the
  variable edits, which Save writes on whatever version is newest.
- **React designs** (references `App.jsx:12:5`, the JSX element's `<`): main writes Tailwind classes
  when the element's `className` is a string (or it has none in a design that writes Tailwind classes)
  and the value has a utility: the unprefixed class of that group is replaced (`md:text-xl`,
  `hover:bg-…` are left alone) or one is added (`p-4` plus a top padding of 32px gives `p-4 pt-8`), the
  default palette by name, off-scale values as arbitrary ones (`text-[33px]`, `bg-[#123456]`). Anything
  else (`className={cx(…)}`, a font family) goes into the `style={{ … }}` object
  ([artifacts.md](artifacts.md#direct-edits)). Selecting a React element reads its source
  (`artifacts.designSource`): a **Classes** section shows its `className` classes as chips, as Save
  will leave them (pending field edits included: pick indigo-600 as the fill and the chip reads
  `bg-indigo-600`). × removes one; the field adds one with completion of the default theme's
  utilities, taking the place of its utility group's class with the same variants (`rounded-full`
  replaces `rounded-lg`, `pt-8` keeps `p-4`: both kept, Tailwind's CSS order would pick). Each is a
  pending edit, shown live since the preview's Tailwind build styles new classes at once. A
  `className` written as code shows no chips and says so. An element made several times from one JSX (a `.map`, `instances: N`) says **Edits all N**
  before anything changes. Text written as plain JSX text is replaced; text written as code (`{title}`)
  says so, and its edit is a request for the agent, as is any edit main refuses as code (`expression`:
  kept after Save, with a toast, for Ask the agent).
- **Ask the agent**: an element the source map cannot edit (no `data-oide-src`: made by a script, a
  page over 2 MB) keeps the fields usable; a note says so, and its changes are
  requests, shown live by selector but not saved. **Ask the agent (N)** first shows the request
  (`AskAgentForm.tsx`), editable, one line per element: "On index.html › `main > h2`: set font-size
  32px, color #1E2430" (class chips: "add the class `md:text-xl`"), and says where it goes; **Send**
  sends it to the selected conversation (or starts one), **Add to Feedback** puts it in the Agent
  panel's Feedback tray to send with the comments. Either way the requests in the form leave the
  pending list (`withoutSent`); one made while the form is open is not in its message, so it stays
  (the form says so). A request in the message undone or taken back meanwhile makes it wait: Send
  and Add to Feedback are off until **Rebuild the message** writes it again from what is pending.
  The Styles tab's Ask the agent (Make a variable in a Tailwind design) is the same form.
- Telemetry: `design_edit` (`section`, including `classes` for the chips; `outcome`: saved, discarded,
  restored (Undo discard), reverted (the list's ×), refused (Save could not write it), via_agent,
  queued (Add to Feedback); `count` bucket; no values) and `design_field_action` (`reset`, `refused`,
  `show_in_code`, `edit_text`, `use_variable`; [telemetry.md](telemetry.md)).

### Layers panel

A design's page as a tree of its elements, as in Figma: reach nested, hidden or overlapping elements,
and restructure the page (reorder, duplicate, delete, group, ungroup, rename) without a prompt.

- **Where** (`LayersPanel.tsx`, wired by `useLayers.ts`): a `ResizableAside` (panel id
  `artifacts.layers`, default 240 px) left of the frame in a design's **Preview**, shown with the
  toolbar's **Layers** toggle (`aria-pressed`) or **Alt+1** (keymap action `artifacts.layers`; inside
  the frame the picker posts `oide-layers-toggle`). The choice is kept while the app runs
  (`feedbackStore.ts` `layersOpen`). It needs the live preview (main's served page with the picker).
- **Tree**: while the panel is open, or the Select tool is on (so the preview's keys below work with
  the panel closed), the frame watches its page (`oide-tree-watch`) and posts `oide-tree` (the
  elements under `body` in document order, at most 2000 and 30 levels deep, `truncated` beyond; again,
  debounced, after any change of the page's elements, and on each page load). Each row: a chevron, an
  icon per kind (frame/section, text, image, button, field, SVG: `frame`, `text`, `image`, `button`,
  `input`, `vector` icons), and a name: `data-name`, else the id, else the first class, else the
  start of the text, else the tag. The first level starts open (`layersModel.ts`); a row's ancestors
  open when it is selected. `role="tree"` with `treeitem` rows (`aria-level`, `aria-expanded`,
  `aria-selected`, roving tab stop). **Alt+click on a chevron** (or Alt+Right / Alt+Left on a row)
  opens or closes every branch at once.
- **Filter** (a search field under the header, "Filter layers"): rows whose name, tag or kind holds
  the text (any case), with their frames for context (dimmed, shown open); "No layers match …" when
  none; Esc clears it, Down goes to the first row (`layersModel.ts` `filterRows`).
- **Selection syncs both ways** with the Select tool: a row clicked (or reached with the arrows) sends
  `oide-select-node { index, src }`, turning Select on; a click in the preview marks its row (the
  frame adds `node`, the row's index, to `oide-selected` while the tree is watched). **Shift+click**
  selects the shown rows from the last row clicked to this one (at most 50; this one last, so it is
  the Design panel's selection: `rangeRows`), **Ctrl/Cmd+click** adds a row to the selection or takes
  it out (`add: true`, as Shift+click in the preview).
- **Keys** (in the tree): Up / Down move, Left closes a frame or goes to the parent, Right opens it or
  goes to its first child, Home / End, **F2** renames (also a double-click on the name): the name goes
  into `data-name` (empty removes it). **Ctrl/Cmd+D** duplicate, **Del** (or Backspace) delete,
  **Ctrl/Cmd+G** group into a frame (a `div` with `display: flex; flex-direction: column`, named
  "Frame"), **Shift+Ctrl/Cmd+G** ungroup (a layer with layers inside), **Ctrl/Cmd+[ / ]** move up /
  down among its siblings. The same keys work in the preview while an element is selected (the
  picker posts `oide-layers-key`), and every action is in the row's menu (…) and its right-click menu.
- **Drag and drop** in the tree: the top quarter of a row drops before it, the bottom quarter after
  it, the middle of a frame into it (last); other rows split in halves. An accent line (or the
  frame's accent outline) shows the drop point; a drop into itself or one that changes nothing is
  refused.
- **Hide in preview** (the eye, or the row menu): `oide-hide` sets `display: none` on that element in
  the frame only. Never an edit, never saved. The app keeps the hidden rows per page (`useLayers.ts`,
  by source; a row without one by its place with its tag and name, hidden again only while the element
  there is still that one) and hides them again after each load (an Undo of a structural edit reloads
  the page), until shown again: the header then says **"N hidden in the preview · Show all"**, and Show
  all shows every one.
- **Edits**: every action is a structural direct edit (`designEdits.ts` `kind: 'structure'`), pending,
  undoable and saved like the Design panel's ([Direct edits](#direct-edits-design-panel)): shown live
  with `oide-structure`, counted in Unsaved changes, written by Save / Ctrl+S through
  `artifacts.applyDesignEdits` as `duplicate`, `delete`, `move { beforeSrc | intoSrc }`, `wrap`,
  `unwrap` and `rename` ([artifacts.md](artifacts.md#direct-edits)). Edits keep their order: property
  edits collapse only between two structural ones. New elements get ids `n1`, `n2`… in the draft: a
  group's `div` is `<path>:n1` and a duplicate's elements their originals' references with `+n2`, in
  the frame and in main alike, so later edits (style the copy, move the group) name them. **Undo** of a
  structural step (Ctrl/Cmd+Z, the Design panel's Undo) and Discard load the page again
  (`DesignFrame` `reload`); the new page plays the steps left, in order.
- **React designs**: main restructures JSX too ([artifacts.md](artifacts.md#direct-edits)) when each
  element the action names is the only one in the page made from its source (`isRestructurable`:
  every reference counted once in the tree, which must not be truncated) and is written as a child of
  a host element or fragment of its file (main's check). An element of a list or of a component used
  twice is a request at once ("is made more than once from its source"); one main finds made in code
  (inside `{…}`, a component's root or child) is refused `expression` on Save and stays as a request
  (as every refused edit does, with the edits that name the new elements it was to make). React owns the page's DOM, so a React structural edit is **not shown live**
  (`isLiveStructure`: only a rename is): a toast says it shows once saved, and until then Layers takes
  no other structural change of the React design (`hasUnshownStructure`: the tree is stale, so a second
  Move up would repeat the first; "Save first"). Its new elements (a
  copy, a group: `<file>:<newId>`, `fileOfSrc` reading the React file) can be named by later edits.
  The panel's note says so.
- **Ask the agent**: elements main cannot write (an element a script made, a page over 2 MB, React
  elements as above) get the same actions as requests (a note says so; nothing changes live), sent
  with Ask the agent like the Design panel's: "On index.html › `section "hero"`: move it before the
  section "pricing"".
- Telemetry: `design_layers_action` (`action`: duplicate, delete, group, ungroup, move_up, move_down,
  drag, rename, hide, show_all, filter (once per panel), range_select); the edits themselves count in `design_edit` as section `layers`
  ([telemetry.md](telemetry.md)).

### Insert and Assets

Add things to a design by hand, as in Figma: a frame, a text, an image, a button, a field, a divider,
or a copy of a reusable block, without a prompt.

- **Insert group** (`InsertTools.tsx`, on a design's Preview toolbar, live preview only): **Frame**
  (F: a `div` named Frame, flex column, padding 16, gap 8), **Text** (T: a `p` that starts in edit mode
  in the frame: type, Enter or a click away commits), **Image** (a file picker: PNG, JPEG, GIF, WebP,
  AVIF or SVG up to 5 MB; it goes into the design as `assets/<name>`, renamed `<name>-2` when the
  design or the pending edits have that name, and the Design panel's alt text field takes the focus),
  **Button**, **Input**, **Divider**. Icon buttons with `aria-label` "Insert Frame"…; F and T are keymap
  actions (`artifacts.insertFrame`, `artifacts.insertText`, rebindable, not while typing) and work
  inside the frame with Select on (`oide-insert-key`). A tool turns Select on and inserts at the
  selection: **inside it, last**, when it can hold elements (the frame's `container`: not an `img`,
  `input`, `hr`, `svg`, media, …), else **right after it**. With nothing selected, **Frame and Text
  are placed with a click** (`oide-place-mode`): the frame draws the insertion line under the
  pointer (as for an Assets drop, below), the status line says "Click where the new frame goes…", a
  click inserts there (`oide-drop-place` with `final`) and Esc cancels (`oide-place-cancel`); the
  other tools go at the end of the page's `body`. The frame selects the new element. Not on a
  variation's page.
- **Design panel › Image** (an `img` selected, `DesignPanel.tsx`): **Alt text** (Enter or leaving the
  field applies it: an `attr` edit) and **Replace…** (a file picker, the same `assets/` copy; the frame
  shows the picked file at once, the alt stays).
- **Make a block** (Design panel › Block, an HTML page's element): name it (Enter) and it gets
  `data-oide-block="<name>"`; a toast says **Added “Card” to Assets** with **Show** (opens Layers ›
  Assets). A name another block has (any case) is refused: the field warns as it is typed ("… is
  already a block (on about.html)") and Enter does nothing. A block says so, with **Stop being a
  block**.
- **Assets** (the Layers panel's second tab, `AssetsPanel.tsx`; `role="tab"`, Left / Right switch):
  **Blocks**: every block on any HTML page of the design (`artifacts.designAssets` for the saved
  version, plus the pending Make a block edits: a new one is listed at once), each with a thumbnail
  (its page served showing only that block, scaled down in a sandboxed frame; a pending one shows an
  icon) and its page, under a note: "Inserting a block adds a copy: later changes to the block do not
  change its copies." Each block's menu (…): **Rename** (in place; a taken name is refused as above),
  **Stop being a block** (both pending `block` edits of its element, on whichever page it is, saved by
  its source) and **Select original** (on the page shown; another page's block says where it is).
  A **right click on a block** (or the Menu key / Shift+F10 on it) opens **Insert at selection** and
  then the same items (`blockItems`); on an **image**, Insert at selection only (`context_menu_opened`
  surface `design_asset`). While nothing can be inserted (`blocked`: the note on top says why) the rows
  are `aria-disabled`, not `disabled`, so they stay focusable and keep this menu: Insert at selection,
  Rename and Stop being a block are disabled there with that reason as their hint.
  **Images**: the design's image files at any path (`img/logo.png` too) with a thumbnail of the image
  itself (`oide-artifact://<id>/<path>` in a sandboxed frame without scripts: the app's CSP keeps `img`
  to its own files) and their size. Enter or a click inserts a copy at the selection (as the tools do).
  **Dragging one** shows a drop layer over the preview: as the pointer moves, the screen sends the
  point (in the page's CSS pixels, from the frame's fit and scale) as `oide-drop-probe`; the frame
  finds the element under it (one with a source when the page carries the map) and answers
  `oide-drop-place`: before or after it along its parent's flow (a flex row or a grid: left / right;
  else above / below), or last inside a frame when the point is in the frame's middle half, or the
  end of the page; it draws the insertion line (and the frame's outline for inside), and the drop
  layer says "Drop to insert Card before the p “intro”". The drop inserts there (`intoSrc`,
  `afterSrc`, `beforeSrc` or the page). A block of the same page is cloned in the frame; one of
  another page shows the copy main will write (`html`). A block inside a block is a plain element in
  the copy (only the original stays listed), and a copy going to a page in another folder has its
  relative URLs rebased (`src`, `href`, `srcset`, `poster`, inline `url()`).
- **Edits**: all are direct edits (`designEdits.ts` structural steps `insert`, `image`, `block`; the alt
  text an `attr` edit), pending, undoable and saved like the Layers panel's: shown live with
  `oide-structure`, Undo reloads the frame, Save writes them through `artifacts.applyDesignEdits` with
  the new images as `assets` ([artifacts.md](artifacts.md#direct-edits)), main copying a block from its
  own source and refusing any HTML that is not a fixed template. New elements get ids `n1`, `n2`… like
  groups, so the new Text's text (`index.html:n1`) is saved with it. A picked image waits in memory
  (base64) with its step until Save or Discard.
- **React designs**: a template goes **into** a selected element (one, not a list) and main writes its
  JSX form when the element's children are static; one whose children are code (`{items.map(…)}`)
  comes back as a request for **Ask the agent**, as do an insert after an element or with nothing
  selected, images and blocks. Blocks are HTML only.
- Telemetry: `design_insert` (`what`: frame, text, image, button, input, divider, block,
  replace_image, make_block); the edits count in `design_edit` as section `insert`
  ([telemetry.md](telemetry.md)).

### Move and resize on the canvas

Grab things as in Figma: resize a card by its corner, drag padding and gaps, drag to reorder, nudge
with the arrows, align three buttons. HTML is a flow layout, so each gesture writes the CSS that
means it (size, padding, gap, order, margin) rather than absolute positions; only elements that are
already positioned (absolute or fixed) move freely.

- **Handles** (drawn by the picker in the frame, in its own layer: never part of the page, the Layers
  tree or the saved file), on the one selected element while Select is on:
  - **Resize** (8 white squares on the edges and corners): sets `width` / `height` in px, which is the
    Size mode **Fixed** (a `flex: 1` along a flex parent goes, as the Design panel's Fixed does). Only
    the axes that changed are written (a corner pulled sideways sets the width alone). **Shift** keeps
    the ratio, **Alt** resizes from the centre (twice the pull). In the flow the element grows right
    and down; a positioned element pulled by its left or top side gets `left` / `top` too.
  - **Padding** (pink bars at the content edge, at least 10 px in; on elements of 40 × 40 and more that
    can hold content): drag to set that side's `padding-*`; **Alt** sets all four (`padding`). The
    padding shows as a pink area with its value while hovering or dragging.
  - **Gap** (a band between each pair of neighbouring children of a flex or grid container, pink on
    hover): drag to set `gap` (a flex container's main axis without wrapping), else `column-gap` /
    `row-gap`; the value shows as it changes.
- **Drag the selection**: in a flex or grid parent it **reorders** (a ghost follows the pointer and an
  accent line marks where it goes; dropping writes a `move` before that sibling, or to the end, like a
  Layers drag); a positioned element **moves** through the sides that hold it: `left` / `top`, or
  `right` / `bottom` for one held there (a badge at `right: 16px` moves instead of stretching), or
  both for a stretched one (found by asking the frame whether setting a side to `auto` would move it).
  A block parent has no order to change. The press on the selection keeps its `pointerdown`
  uncancelled (Chromium sends no mouse events after a cancelled one), so the drag can start.
- **Smart guides**: resizing and moving snap within **4 px** to the edges and centres of the siblings
  and the parent (its border and content edges); the snapped line shows in pink across the parent,
  with the distances to the nearest neighbour on each side in red, as Alt measuring draws them.
- **Arrow keys** nudge the selection by 1 px (Shift: 10): `margin-left` / `margin-top` in the flow,
  the sides that hold it when positioned. A margin that is `auto` on that side (a card centred with
  `margin: 0 auto`, an item pushed with `margin-left: auto`) is not pinned to px: the frame posts
  `oide-canvas-refused` and a toast says why. With several selected, every one of them moves (the
  outermost ones: an element inside another selected one moves with it), as **one** step (the frame
  posts one `oide-canvas-edit` whose `also` lists the others), or none does when one is on an auto margin.
- **Multiple selection**: **Shift+click** in the preview (or a Shift+click on a row in
  [Layers](#layers-panel)) adds an element or takes it out; each gets an accent outline, the last one
  is the Design panel's selection, and resize handles hide. The Design panel then starts with
  **N selected** and an **Align and distribute** toolbar: Align left / horizontal centres / right /
  top / vertical centres / bottom, Distribute horizontally / vertically (`arrangeModel.ts`):
  - siblings in a **flex** container: the container's CSS. Aligning along its direction sets
    `justify-content`, across it `align-items`; distributing along its direction sets the `gap` that
    spaces them evenly between the first and the last (across it is off, with the reason);
  - **positioned** elements (absolute or fixed): the sides that hold each one (`left` / `top`,
    `right` / `bottom`, or both);
  - anything else is off with the reason, shown under the toolbar and in each button's title (the
    buttons stay focusable with `aria-disabled`; pressing one says why): a mix of positioned and
    in-flow elements, different parents, a grid or block parent ("add auto layout to it first").
    Distribute needs three or more.

  The Layers keys act on the **whole selection** (`layersModel.ts` `planMulti`, one step each), pressed
  in the preview, or in the [Layers](#layers-panel) panel or from a row's menu on any of the selected
  rows (on a row outside the selection they act on that row alone):
  **Ctrl/Cmd+D** duplicates every one (the selection moves to the copies), **Del** deletes every one
  (the selection goes), **Shift+Ctrl/Cmd+G** ungroups those that hold layers, and **Ctrl/Cmd+G**
  wraps them in one frame when they are siblings next to each other with an HTML source. Otherwise a
  toast says why and nothing changes ("Grouping several layers isn't supported yet when they sit in
  different frames", "… when other layers sit between them", "… for elements not written in the
  page's HTML"); moving several up or down (Ctrl/Cmd+[ / ]) is not supported yet and says so too.
- **Edits**: every gesture is a step of pending edits like the Design panel's
  ([Direct edits](#direct-edits-design-panel)): live in the frame, Undo / Redo (Ctrl/Cmd+Z in the frame
  or the panel), counted in Unsaved changes and written by Save / Ctrl+S through
  `artifacts.applyDesignEdits` (`useCanvas.ts`). While the edits cannot change (Code unsaved, a
  conflict) a gesture is put back in the frame with the reason. Elements the source map cannot write
  become requests for the agent, as in the panel.
- Telemetry: `design_canvas_action` (`action`: resize, padding, gap, reorder, move, align, distribute;
  [telemetry.md](telemetry.md)); the edits count in `design_edit` (sections size, spacing, layout,
  layers).

### Styles and variables

The design's colours and text styles in one place, as Figma's styles and variables: change one and
it changes everywhere (`DesignStyles.tsx`, the Design panel with nothing selected).

- **Read from the saved version**: its pages, stylesheets and components (`.jsx` / `.tsx`; plain
  `.js` / `.ts` are not read, since a colour there may feed a canvas or a chart, where `var()` means
  nothing) (`artifacts.files` / `artifacts.readFile`, text files only, at most 60 of 512 KB each; the
  saved entry when main lists none), scanned by pure helpers in `model.ts` (`scanDesignStyles`):
  custom properties declared on `:root` (in a stylesheet, a page's `<style>`, or a template string of
  a React design) with every declaration (one inside `@media` / `@supports` is marked as an override;
  one inside `@layer`, `@container` or a nesting wrapper is not; the value shown is the unconditional one) and the number of `var()` uses; colours written out as hex,
  `rgb()` or `hsl()` in CSS declaration values only (stylesheets, `<style>`, `style=""`, a component's
  style objects, values with commas kept whole, and template-string CSS), grouped by hex (`#fff` = `#FFFFFF` = `rgb(255 255 255)`),
  not counting a variable's own value, `url(#fragment)`, ids, script code, comments or page text; text style combinations (font family / size / weight / line height
  set together by a rule, a `style` attribute or a JSX style object, `font` shorthand included);
  spacing (padding, margin, gap) and radii in use. All with counts.
- **Colours** › **Variables**: each with a colour picker (when its value is a colour), its value as a
  field, and its uses. An edit goes to the preview frame at once (`oide-set-vars`: the picker sets the
  property on the page's root; sent again on every page the frame loads, so it shows across a
  multi-page design). The edits are kept in `draftStore.ts` (`designVars`) like the
  [direct edits](#direct-edits-design-panel): they count as unsaved (Unsaved changes, the close dialog's
  Keep as draft, the grid's Unsaved badge, Code read-only) and stay live when Select goes off, an element
  is selected or the view closes. The Design panel's footer strip says how many changed, whatever is
  selected: **Save** (also the header's Save and Ctrl/Cmd+S, after the direct edits; with direct edits
  to save the strip's button reads **Save all** and says it saves those first, since variables saved
  alone would leave them on an older version) reads the current
  version's files again and writes every unconditional
  declaration as one version (`designDrafts.ts` `saveVariableEdits`: `artifacts.writeFiles` with that version as `baseVersion`, note
  "Changed --accent"; `applyVariableEdits`); an override inside `@media` or `@supports` (a dark theme)
  keeps its value, and the row says so. A variable declared only inside `@media` / `@supports` has
  that declaration written (the row says so too). If nothing can be written, the view says so and the
  edit stays: it is never dropped silently. Only the variables the files then hold with the typed
  value leave the pending edits: one a newer version no longer declares (an agent removed or renamed
  it since it was typed) stays, a toast says so, and the Styles tab shows it under Variables as "not
  saved" with **Ask the agent** (the request form, "Set the CSS variable --brand to #0000FF on
  :root …") and **Discard**. **Discard** puts the saved values
  back in the frame, with Undo discard. The
  Viewer takes that version as its own (no "Updated by" notice) and the preview reloads on it. Not
  while the Code view has unsaved edits (the strip says so). A value must be one CSS value that cannot
  break the file it is written into (`validVariableValue`: no semicolon, braces, angle brackets,
  backslash, backtick or comment; quotes and brackets closed).
- **Colours** › **In use**: each colour, "N uses in M files" (the files on hover) and **Make variable**:
  a name (`brand-blue` or `--brand-blue`; a taken name is refused), then what will change before
  anything is written: "Replaces 4 uses of #7AA2F7 with var(--brand-blue) in index.html (2), … and
  declares --brand-blue in styles.css". **Make variable** writes it as one version (`makeVariablePlan`):
  every counted use replaced, the variable declared once in the main stylesheet (in an unconditional
  `:root`, never only under `@media`; the one with a `:root` already, else the one the entry links, else the first), and in the `<style>` of a page with
  uses that does not link it (a design without a stylesheet: each page that uses the colour). Another
  stylesheet with uses gets its own declaration when some page loads it without the declaring sheet.
  An `.svg` file with uses is its own document: it gets the declaration in a `<style>` inside its
  `<svg>` element, so it stays well-formed XML. A React
  design declares it in its component's template-string `:root` (its runtime loads no stylesheet); one
  styled with Tailwind classes (no `:root` to add to) offers **Ask the agent** instead: the
  request is shown first (the same form as the Design panel's), then sent or added to the Feedback tray.
- **Colours** › **From design rules** (a design with [Design rules](artifacts.md)): the colours the
  rules name (`--accent: #7AA2F7` gives the name; otherwise the words before it on the line,
  `rulesColours`) that the design does not use yet, each with **Add variable** (declared, nothing to
  replace). A variable whose value differs from the colour the rules give its name is flagged
  ("Design rules: #7AA2F8", **Use it** puts that value in the field).
- **Text styles**, **Spacing**, **Radii**: the combinations and values in use, most used first.
- With a selection, **Fill** and the **Text** colour name the variables holding that colour first
  (`var(--accent)`, `variablesForColour`), and **Text** names the text style the element matches
  (`textStyleFor`).
- File text is only ever shown as text; swatches are painted from the parsed hex only.
- Telemetry: `design_styles_action` (`action`: edit_var, make_var; [telemetry.md](telemetry.md)).

### Canvas

Figma's infinite canvas for a design: every page at each chosen size side by side as **frames**, zoomed
out to see the whole and in to adjust a detail (`Canvas.tsx`, geometry and layout in `canvasModel.ts`).
Designs only (not extension types), from the View switch: **Preview | Canvas | Code | Compare**.

- **Frames**: a new canvas has a row per page (the entry first, then the design's other `.html` pages;
  a React design has its one page) and a column per size, **Desktop 1440** and **Mobile 390**, each
  labelled above it "index.html · Mobile" (a custom width reads "1024 px"). At most **12** frames (the
  first pages first). Each frame is a live `DesignFrame` laid out at its CSS width and its device's
  height (Desktop 900, Tablet 768 × 1024, Mobile 844; a custom width the nearest class's), or with
  **Full height** its page's (below), on the page's
  own URL: `artifacts.previewUrl` takes an optional `page` (main checks it is an `.html` / `.svg` file of
  the current version, `designPageUrl`). The canvas is scaled by one CSS transform. A frame more than
  400 px off screen is **paused**: its `DesignFrame` is unmounted ("Paused off screen") until it comes
  back, so twelve frames never run twelve pages at once. Frames ask no "Allow this site?" (they show
  what is allowed; Preview asks). Without the desktop app's preview URL (dev:web, `?artifact=<id>&view=canvas`)
  each frame falls back to srcdoc, another page than the entry read with `artifacts.readFile`.
- **Pan and zoom**: drag the empty canvas, **Space+drag** or **middle-drag** anywhere, scroll
  (Shift+scroll sideways) or the **arrow keys** (focus on the canvas; 60 px, Shift 300 px) to pan;
  **Ctrl/Cmd+scroll** or a trackpad **pinch** zooms around the pointer (2% to 400%; `wheelView`), also
  over a frame with a tool on (its picker passes Ctrl/Cmd+wheel on as `oide-wheel`, below);
  **Ctrl/Cmd+=** / **Ctrl/Cmd+-** step the zoom (anywhere but a text field, so on the Canvas they zoom
  the canvas, not the app); **Shift+1** zooms to fit (`zoomToFit`: every frame inside the viewport with
  48 px around, never above 100%), **Shift+2** zooms to the active frame (else the one nearest the
  middle; `zoomToFrame`), **Shift+0** is 100% (by key position, `KeyboardEvent.code`, not while typing or
  on a control). With the focus inside a frame's page the picker passes these keys on (`oide-canvas-key`).
  The **zoom % menu** has Zoom in / out (steps 10, 25, 50, 75, 100, 150, 200, 400%), Zoom to fit, Zoom
  to frame, 50%, 100% and 200%, each with its shortcut, and **Reset layout** (a row per page at Desktop
  and Mobile, as a new canvas starts; **Undo** on its toast puts the frames and view back). With no tool on, frames take no pointer input, so the canvas pans
  and zooms over them; a frame served without the picker (srcdoc) takes none with a tool on either.
- **Add frame** (a dialog): Page (the design's pages) and Size (Desktop 1440, Tablet 768, Mobile 390,
  or Custom width, 240-2560 px); the frame goes right of the others, and the view zooms to fit when it
  lands off screen. Disabled at 12, with the reason. Each label's eye button (shown on hover or focus, with the ×; or a **double-click** on
  the label) opens that page at that size in **Preview** (a custom width opens at Custom with that width, portrait; the toolbar then
  shows the page and "Show index.html" to go back to the entry). Its **⋯ menu** sets the size
  (Desktop 1440, Tablet 768, Mobile 390, "Current" on the one it has, or **Custom width…**, a dialog),
  **Show full page height** / **Show device height**, **Duplicate frame** (a copy right of the frames on
  its row; not at 12), **Zoom to frame** and **Remove frame**. A **right click on the label** opens the
  same items (one list, `frameItems`) under **Open in Preview**, as the Layers rows do
  ([design-system › Right-click menus](design-system.md#right-click-menus); `context_menu_opened` surface
  `design_frame`); the label keeps `bg-selected` while it is open. **Full height**: the picker posts the
  page's height with the viewport height it measured it at (`oide-page-height { h, vh }`: the body's own
  height, so a frame can shrink again; again whenever the page or the frame changes size). The Canvas
  keeps only a measurement made while the frame was at its **device height** (`withPageHeight`): inside
  a Full height frame, content sized by the viewport (a 100vh hero, `body { min-height: 100vh }`) grows
  with the frame, and taking that measurement would feed back until the limit. A report from inside the
  tall frame that disagrees with the stored height (the page grew after its first measurement: a React
  render, an image, a font) puts the frame back at its device height to **measure again**
  (`judgeHeight`), once the page has rested for 800 ms (`RECHECK_DELAY`): a report that agrees with the
  stored height meanwhile calls it off, so a frame reopened on a React design does not drop to its
  device height for the moment before the page renders; if that check gives the stored height again, the disagreement was viewport-sized
  content growing with the frame, and that height is **settled** for this page load. At most 5 rechecks
  per load, so a page whose height never rests cannot keep the frame flickering. It is kept with the frame
  (`pageHeight`, 200 to 20 000 px, and `pageVersion`, the saved version measured on: another version
  forgets it); off for a srcdoc frame, which has no picker. A frame's **right edge** drags to any width
  (240-2560 px; a separator, so Left / Right change it by 10 px, Shift 100 px). A new width forgets the
  height measured at the old one, shows the frame at its device height and sends it `oide-canvas-frame`
  again, so the picker measures again even when the page is just as tall there (it otherwise posts only
  a changed height or viewport); heights posted while the edge is being dragged are not kept.
  The **×** (or Remove frame) removes the frame at once, with **Undo** on the toast (10 s), which puts it
  back where it was in the list (`restoreFrame`; refused, with the reason, if the canvas filled up
  meanwhile). **Drag a label** to move its frame. An **empty canvas** offers **Add frame** and **Add
  all pages** (the default layout).
- **Saved version only**: the frames show the saved version, never unsaved edits. When there are any, a
  line above the canvas names them, "Showing saved v3. 5 unsaved edits, 1 request for the agent and your
  unsaved code changes aren't shown here.", with **Save** (the Viewer's Save, while it has something to
  write: Code's entry edits first, else the Design panel's). The status line starts "Showing saved v3.".
- **Layout kept per artifact** in UI state, never in the design's files: the frames (page, width,
  position) and the view (zoom, pan) in `localStorage` (`oide.design.canvas`, keyed by artifact id, the
  100 designs changed last, each parsed field by field on read), so it survives closing the design and
  restarting oIDE. Frames whose page is gone are dropped; a canvas whose pages all went starts over;
  one the user emptied stays empty. The View switch remembers Canvas as the last view (designs only).
- **Select, Design panel, Comment and measuring** work in whichever frame is clicked: the toolbar's
  Select (V) | Comment (C) switch is on the Canvas too, every loaded frame's picker gets the tool, the
  frame a pick or a selection came from is the active one (accent outline and label), the Design panel
  shows its selection (Enter / Tab and the breadcrumb move it there), and a new selection in another
  frame clears the old one's outline. Pointer input reaches the frame through the zoom (the browser maps
  it through the transform); what the screen draws over a frame maps the picker's page coordinates back
  (`frameRectToScreen`: `(frame.x + rect.x) × zoom + pan`), so a comment's form sits on the picked
  element at any zoom. A pin made there records its page and the frame's width. Space+drag still pans
  with a tool on. Check stays on Preview.
- **Inspect only**: Select on the Canvas inspects and measures but never edits. On each page load the
  Canvas sends the frame `{ type: 'oide-canvas-frame', on: true }`, and the picker then draws no resize,
  padding or gap handles, ignores drags of the selection, edits no text on double-click and takes none
  of the edit keys (Ctrl/Cmd+Z, Ctrl/Cmd+S, Del, Ctrl/Cmd+D and the other Layers keys, F / T, arrow
  nudges, Alt+1), so no change ever shows in a frame only to be lost. The status line and the Design
  panel (its `note`) say "Inspect only on the Canvas. Open in Preview to edit.", the panel's Open in
  Preview opening the active frame's page and width.
- Telemetry: `design_canvas_opened` (`frames`, a count bucket; once each time the Canvas opens) and
  `design_canvas_frame` (`action`: size, drag_width, full_height, duplicate, remove, undo_remove,
  reset_layout, undo_reset; [telemetry.md](telemetry.md)).

### Variations

Comparing a few directions of a design side by side ([artifacts.md](artifacts.md#variations): the
`variants/` convention, the contract and how a pick is written).

- **Explore variations…** (Agent panel, designs only, a ghost button above the composer, with or without a
  conversation): fills the composer with "Make 3 distinct variations of <entry> exploring <what to explore>.
  Keep <entry> as it is." (`variationsPrompt`; after what is typed there already), focuses it and selects
  `<what to explore>` so typing replaces it. Nothing is sent until the person sends it.
- **Variations** (the View switch's last choice, Preview | Canvas | Code | Compare | Variations, shown only while the
  design's current version has variations, `variantsOf` over the Files list): on the left the **Current** card
  (a `section` "Current page", 280px, accent border, sticky: the entry page scaled, the baseline to judge the
  variations by, with **Open**, which shows it in Preview), and beside it a grid of cards
  (`Variations.tsx`, `ul` "Variations", auto-fill at 280px), each a scaled live preview (`DesignFrame` with
  `scaled`, `noScroll` and `page`: the variant's page through `artifacts.previewUrl { page }`; where main serves no
  preview, the page's own HTML in srcdoc), the variant's name, the agent's one-liner from its `README.md` (`variantBlurb`), and:
  - **Use this one** (primary): one new version noted "Used variant <name>" (`promotePlan`); the entry
    editors load the new text, nothing is announced as someone else's. Disabled while the entry has unsaved
    edits ("Save or discard your changes to the entry first."). Then a status line says "<title> now opens on
    variant <name>. N other variations are left." with **Discard the others** (danger). When a file of the
    variant had the name of one of the design's (its own `style.css`), the toast says which files it kept under
    a new name ("…so the variant's are bold-style.css"); the design's own file is untouched. Pins on the
    variant's page move to the entry.
  - **Open**: Preview full size on the variant's page with no tool on (the thumbnails are cut and do not
    scroll); the toolbar then says "Variant <name>" with **Show <entry>** (the Canvas's page chip) and **Back to
    variations**.
  - **Compare with current**: the entry and the variant's page in Visual compare (`VisualCompare` with
    `VisualSide.current`: two pages of the current version, served as Preview serves them, not as snapshots),
    Side by side or Overlay with synced scroll, at the Preview's Size, inside the Variations view, headed
    "Variant <name> beside the current page, <entry>" with **Back to variations**, **Open** and **Use this one**.
  - **Comment** (ghost): Preview on the variant's page with the Comment tool on, the same toolbar chip. Pins
    record the variant's page.
  - **Discard** (ghost): deletes its files as a new version ("Discarded variant <name>"), and the comments
    pinned on its page ("…and the comment on it"). When comments would go, a dialog asks first ("Discard
    variant <name>?" / "Discard N variations?", saying how many comments are pinned there; **Keep** or
    **Discard with the comment(s)**, danger); Discard the others asks the same way.
  - **Undo** on the toasts of Use this one and Discard (shown 15 s): restores the version before as a new one
    (`artifacts.restore` with `baseVersion` the version it made; "Couldn't undo…: a newer version … was saved
    since. History still has vN." otherwise) and puts the comments back (moved ones on the variant's page,
    removed ones with their numbers; `feedbackStore` `putBack`). It waits while the entry has unsaved edits
    ("Save or discard your changes … first, then undo … from History.").
  When none are left, the view goes back to Preview and the switch drops Variations. That step only leaves
  Variations: a view picked meanwhile (Code clicked as the last one goes) stays (an updater in `Viewer.tsx`;
  `Editors.test.tsx` › "Code clicked the moment the last variation goes stays on Code").
- Conflicts (someone saved meanwhile) show the Viewer's error line ("Someone saved a newer version meanwhile.
  Try again."); nothing is written.
- Telemetry: `artifact_variants` ([telemetry.md](telemetry.md)).

### Header (`ArtifactHeader.tsx`)

Every open artifact (doc, design, whiteboard, board) uses one header shell, so Back and the title sit
in the same place and row 1 has the same height (56px, `h-14`) for every kind. Row 1 never wraps
(`items-center`, no `flex-wrap`): **Artifacts** (back), the title (`h2`, cut short, full title in
`title`) over one meta line (also cut short, full text in its `title`), an optional badge after the
title ("Unsaved changes"), and the actions on the right. An optional **strip** (`ArtifactHeaderStrip`,
32px, `bg-panel`, `border-b`) sits under it for status that comes and goes, so a hold reason or a sync
warning never moves the actions or changes the height of row 1. Only boards use the strip today.

The wrapper is a container (`@container`), and its parts give way by the header's own width (container
queries, as `AgentPanel.tsx` uses), never the window's. For a board: below 1040px the flow line becomes
an info icon; below 900px **Plan with an agent…** and **Research…** show their icons only (name and tooltip
keep the label); below 820px the sync line hides; below 760px **Search cards** becomes an icon button that opens
the field (`/` opens and focuses it too; it closes again when empty and it loses focus). The open
artifact's canvas ([Artifacts.dc.html](../raw/design/Artifacts.dc.html)) draws only the library, not an
open artifact's header, so this layout adds to the design rather than departing from it.

### Plan the build

A design hands itself to the factory in one step (`PlanBuild.tsx`, `usePlanBuild`): **Plan the build…**
(agents icon) in the open view's header before Save, in its **More actions** menu, and in the details pane
under Open / Give to an agent. Designs only, with files and not a broken import. It opens the board's
[Plan with an agent](kanban-boards.md#plan-with-an-agent) dialog on a board of the design's project
(`artifacts.list { projectId, kind: 'board' }`, the most recently changed first; a **Board** select when
there are several, else "Board: <title>"), with the design as an Artifact context chip and the goal
"Build the design <title> in this project: split it into cards a builder can finish, each linking the
design." (both editable). The planner's brief then asks it to set `designs` on every card that builds
part of the design, so the cards it adds show it in their **Designs** row and the design's **On cards**
lists them. On success the board opens (`navigate('artifacts', { artifactId, open: true })`) with its
Agent panel on the planning agent, and a toast says the cards link the design.

Picking another board reads it first (`artifacts.get`): until then the select's hint says "Reading the
board…" and **Start planning**, Ctrl+Enter and Changes since wait (`PlanDialog`'s `boardLoading`), so the
plan never goes to the board the person moved away from. The goal and context stay as they are and stay
editable. If the picked board can't be read (its file deleted or unreadable), the dialog stays open: the
select goes back to the board already read (not read again) and shows "Can't read <title>: <reason>. The
cards go to <board>." under it (`role="alert"`), keeping the goal, context and images. Only a failed first
read, with no board to plan on, closes the dialog with an error toast.

**Changes since** (`Board/DesignSinceField.tsx`, model in `Board/designSince.ts`): planning a design again,
the person should not have to remember which version the last build came from. For each design chip in
the context, a select labelled **Changes since** (with several designs, "Changes since in <title>") sits
under the Context row: "Nothing: plan the whole design" and every earlier kept version, newest first, as
`v<n> · <note> · <date>` (`artifacts.get`'s `versions`). Its default, in this order:

1. the version recorded by the design's last plan (`artifacts.designPlanned`), the option ending
   "(last planned <date>)";
2. else the design's version that was current when the newest card on this board linking the design was
   created (cards' `designs` and `createdAt`, versions' `ts`), "(when the cards were planned)";
3. else Nothing (a first build).

A guessed version that is no longer kept is skipped for the next rule; the current version is offered
only when it is the default (the design is unchanged). The default follows the board when the person picks
another one, until they pick a version themselves. Under the select: the counts from
`artifacts.designChanges` ("6 versions, 4 files changed"), "No changes since v<n>" when the design is
unchanged (no call; Start stays available), or "The planner gets the whole design (v<n>)." for Nothing.
A chosen version pruned after the dialog read the list is not an error: `artifacts.designChanges` lists
the changes from the oldest kept version after it (`notKept`), and the line says "v3 is no longer kept;
showing changes from v5: 4 versions, 2 files changed"; the planner's change list carries the same note.
While the person has not edited the goal it follows the first design's choice (`PlanDialog`'s
`designGoal`, `planBuildGoal(title, { from, to })`): "Update the build of the design <title> to its v<to>:
plan every change since v<from> into cards, each linking the design.", back to the build goal for Nothing
or an unchanged design. Start waits until the context's artifacts are read and sends
`designSince: [{ id, version }]` for every design with a version (none for Nothing), so the planner's
first message lists what changed ([kanban-boards › Plan with an agent](kanban-boards.md#plan-with-an-agent)).

Disabled, with the reason as its `title` (and, in the details pane, as a line under it), when the design
has no project ("This design belongs to no project, so there is no code to build it in.") or the project
has no board ("<project> has no kanban board to plan on. Create one with New board."). Then **New board**
(details pane, and More actions) creates a board titled "Backlog" in the project's repo
(`artifacts.create { kind: 'board', location: 'repo' }`, the default columns) and opens the dialog on it.
Telemetry: `board_plan_started` with `source: 'design'` and `design_since` (the default kept and the rule
that gave it, or what the person picked instead).

**Save first.** The planner reads the saved version, so unsaved edits (the entry, another open file, the
Design panel's edits) come first. In the open view the button (and its More actions item) becomes
**Save and plan…**, titled "Save the design first: the planner reads the saved version. Save and plan
saves your edits, then opens the plan."; it runs the view's Save and opens the dialog once nothing is
unsaved (a failed save shows its error and opens nothing). With a newer version to settle (the conflict
banner) it is off: "… Settle the newer version first (Keep mine or Use theirs).". In the details pane a
kept draft or Design panel edits turn it off: "… Open it to save or discard your edits." (`usePlanBuild(meta,
edits?)`, `PlanBuildEdits`). **New board** (when the project has no board) follows the same rule, since it
opens the plan too: in the open view it saves first, then creates the board and opens the dialog; in the
details pane, or with a conflict to settle, it is off with the same reason (`createBlocked`, `createHint`).

**Already on cards.** Plan the build reads the design's [On cards](kanban-boards.md#designs) before the
dialog opens. When cards already link it, the dialog shows **Already on N cards** ("1 of 3 done, on
<board>": the board most of them are on) under the board, with two radios and **Open the board** (opens
that board and closes the dialog):

- **Plan only what's not covered** (the default): the goal becomes "Build what the design <title> still
  needs in this project. It is already on N cards (listed for you below): plan only what they don't
  cover, each new card linking the design." and `artifacts.planBoard { covered: 'missing' }` makes main
  list those cards (title, card and board id, column, done) in the brief's **Already on cards** section
  (`boardPlanBrief({ covered })`, read with `ArtifactStore.cardsLinking`), with "never add a card that
  repeats one".
- **Plan the whole design again**: the usual goal, `covered: 'all'`.

Picking a radio rewrites the goal (it drops the person's edits so the goal follows the choices again).
With **Changes since** set to an earlier version, the goal stays "Update the build … plan every change
since vN" and `covered` still lists the existing cards in the brief; with Changes since on Nothing (or
the current version), Plan only what's not covered gives the "still needs" goal. The counts are over every card that links the design, also past the 50
the list holds (`total`, `done`); the brief then lists the first 50 and says how many more there are.
`covered` goes with the plan only while the design is still in the context (main lists cards only for
the designs there): removing the design chip with Plan only what's not covered turns **Start planning**
off with "<design> is no longer in the context, so the planner would not get the cards it is already
on. Add it back, or choose Plan the whole design again." A failed read of the cards counts as none (the
dialog opens as for a design on no card). Telemetry: `board_plan_started { covered: none | missing | all }`.

### Research hand-over

A [research record](research.md) (a doc marked `ArtifactMeta.research`) hands itself over to the work it calls for
in one step, the record going to the agent that does it, as a design's [Plan the build](#plan-the-build) does
(`Research/handoff.tsx`, `useResearchHandoff(meta, edits?)`, `ResearchHandoffSection`). Three actions, on research
records only (never a plain doc, a design or a board): in the open view's header before **Save**, in its **More
actions** menu, and in the details pane under **Open**.

- **Plan cards…**: the board's [Plan with an agent](kanban-boards.md#plan-with-an-agent) dialog on a board of the
  record's project (a **Board** select with several, the most recently changed first, the board in
  `research.from` preselected), the record as an Artifact context chip and `researchPlanGoal({ title })` as the
  goal, both editable, `source: 'research'`. Start opens the board with its Agent panel on the planning agent.
  No board: off with "<project> has no kanban board to plan on. Create one with New board." and **New board**
  (creates "Backlog" in the repository and opens the dialog on it). No project: off, with the reason as its
  `title` (and under the buttons in the details pane).
- **Create design…**: a small dialog: **Title** (prefilled "<record title> design"), **Where it lives** (the
  project's repository or Personal; the record's own place by default; New artifact's `LocationField`). **Create
  design** calls `artifacts.create { kind: 'design', from: 'research' }`, files it in the record's folder
  (`artifacts.place`, when the record sits in one), then `artifacts.startAgent { text: researchDesignBrief({ id,
  title }), context: [the record] }`, and opens the design on its Agent panel (`openArtifactAgent`). An agent that
  can't start leaves the design made and says so in a toast.
- **Write doc…**: the same for a doc, with a **Type** select (Spec, PRD, ADR draft, Summary; `ResearchDocType`)
  that goes into `researchDocBrief({ id, title, docType })` and the title ("<record title> Spec" until edited).

**Save first.** The agents read the saved record. In the open view, unsaved edits turn each action into **Save and
plan cards…**, **Save and create design…**, **Save and write doc…**: it runs the view's Save, then goes on; a failed
save opens nothing. With a newer version to settle they are off: "Save the record first: the agents read the saved
version. Settle the newer version first (Keep mine or Use theirs)."; in the details pane a kept draft turns them off
with "… Open it to save or discard your edits." New board follows the same rule.

**A record still changing.** While a research conversation of the record is on a turn (queued, starting, running,
or waiting on a permission or a question), or the record is still at version 1 (only the skeleton), the dialogs say
so in one line, "The research agent is still writing: the record may change." / "The record is still empty.",
without blocking. Telemetry: `research_handoff { to, via: 'button', outcome: 'started' }`, observed in main from
`artifacts.planBoard { source: 'research' }` and `artifacts.create { from: 'research' }`, next to
`board_plan_started { source: 'research' }` and `artifact_created { from: 'research' }`.

### Research records

A [research record](research.md) is stored as a doc (`ArtifactMeta.research`, ADR 0056), so it carries marks of its
own (`Research/ResearchRecord.tsx`; `isResearch(meta)`, `kindTabOf`, `kindLabelOf`, `researchQuestionShown` and
`researchStripState` in `model.ts`):

- **Grid**: the kind filter's **Research** tab lists the records only; **Docs** leaves them out; **All** shows
  both. Search and the project scope work as before (a search for "research" finds the records too). Each record's
  card has the **Research** type badge on its second line, where a plain doc's reads "Doc" (`ArtifactKindBadge`: the
  `research` stroke icon, accent text on the card, 7:1).
- **Details pane**: the kind reads "Research record". A **Question** section shows what was asked, cut at 300
  characters (the whole in its `title`), and, when the artifact in `research.from` is still in the library,
  "Started from <title>" as a link that opens it (in its own folder).
- **Open view**: the meta line reads "Research record · v<n>". An `ArtifactHeaderStrip` (`ResearchStrip`) shows
  state from the record's live conversations (`artifactAgentOf`): "Researching… the record updates as the agent
  writes" (a pulsing green dot, `text-ink-2`) while one is on a turn; "The research agent has a question for you"
  (`text-warn`) with **Answer** while one waits for an answer or a permission (it wins); no strip otherwise. The
  strip sits under the header's first row, which keeps its 56px. The doc editor, the Files panel (`sources.md`, `notes/…`), History and Compare are as for any doc.
- **Answer** goes to the question, also when the Agent panel already shows it (`feedbackStore` `goToQuestion`, a
  one-shot `question` ask with a new `seq` per click). It opens the panel, leaves another, a new or a past
  conversation and History, and shows the asking conversation at its latest message, even if you had scrolled up.
  The focus goes where the answer goes: the first control of a question form (nothing is picked); the prompt itself
  for another permission or a plan, never one of its buttons, so a stray Enter approves nothing; the composer, its
  draft kept, when the turn ended with a question in plain text (`has-question`). That place has an accent outline
  for 2 s (`useGoToQuestion` in `AgentPanel.tsx`). Once handled the ask is cleared: hiding and showing the panel, or
  reopening the record, does not move the focus again.
- **Agent panel**: on a record the empty state says "Ask a follow-up or a new question about this research. When it
  is ready, ask what cards to create, or for a design or a doc." (in place of the doc's two lines), and both
  composers' placeholder is "A follow-up, or ask for cards, a design or a doc…". The new-conversation pickers offer
  Claude Code only (no Agent CLI select) and no Bypass (`useModeChoices(…, noBypass)`, also in a running
  conversation's mode picker and Shift+Tab cycle); main refuses both (`artifact-agent.ts`).

Tests: `model.test.ts` › "research records" (the filter, counts, labels, the cut question), `Artifacts.test.tsx` ›
"Research records" (the badge and filter; the question and Started from, and none when that artifact is gone; the
meta line, the strip's two states and Answer with the Agent panel hidden and open, the first row's height;
every type's badge: icon, label, colour, one shape; the badge and strip contrast from `tokens.css`), `AgentPanel.test.tsx` › "A research record" (the research empty state
and placeholder, no Agent CLI, Antigravity, Codex or Bypass on a record; the usual ones on a plain doc) and "Answer on
a research record's strip goes to the question" (each focus target, each thing it leaves, a second click, once only,
the transcript's scroll).

### Boards (kanban, [ADR 0022](../../adr/0022-kanban-boards.md))

Model, operations and agent tools: [kanban-boards.md](kanban-boards.md). Code: `Board/`.

- **Designs on cards** ([kanban-boards.md › Designs](kanban-boards.md#designs)): the card panel's
  **Designs** row (`Board/CardDesigns.tsx`: thumbnail, title that opens the design, Unlink, "Design
  deleted", **Link a design…**), an image icon with the count on board cards, and on a design or
  whiteboard the **On cards** section in the detail pane and an "On cards:" strip under the open
  view's header (`DesignCards.tsx`, `artifacts.designCards`). A link opens the board on that card
  (`cardId` on the artifacts route, `BoardViewer`'s `initialCardId`).

- **Grid and detail pane**: a **Boards** kind tab; the thumbnail and the 190px preview are
  `BoardMini` (each column's coloured label and count over its first cards; the preview is a
  `role="img"` "Board: <title>, N columns, M cards"); `KindThumb` draws four lanes for version 0.
  New artifact (create) offers **Board** (and Files detects a `board.json`); a claude.ai link never
  makes a board.
- **Open (`BoardViewer.tsx`)** in place of the Viewer, under the shared header (below). Row 1: back
  button, title, "Board · project · vN · N cards · last change by <you / agent> <time>", then
  **Search cards** (200px; `filterCards`: every word of the query, in any order, in the title,
  description or property values, `-` and `_` read as spaces, `lib/search.ts`; drag and drop is off while
  searching; `/` focuses it, action `board.search`), **Plan with an agent…**, **Research…** (Research with an
  agent… with the board as `from`, [kanban-boards](kanban-boards.md#plan-with-an-agent)), **New card** (primary;
  adds "Untitled" at the top of the first column and opens it), a gear icon button **Columns and
  properties** (its name and tooltip), and More actions (Sources, Autopilot readiness, Rename,
  Move to repository… or Move to Personal…, Delete). A moved board keeps its id, so its cards, approvals
  and linked designs stay. The **status strip** under it (`role="group"` "Board status"): on the left the Autopilot
  switch, its state line (cut short, full text in its tooltip), Trust this project… / Set a Queue
  column… / Check main again when they apply, and "Ready: 7 of 9"; on the right the sync line, **Sync
  now** (28px) and the flow line ([screen-usage](screen-usage.md)). The right side only takes the room
  the Autopilot side leaves, so its lines give way first (the flow line, then the sync line); below
  1040px of header width the flow line becomes an info icon with the line as its tooltip, below 820px
  the sync line hides (Sync now's tooltip says it, and turns Sync now amber for a warning). A board
  with no project, no source and nothing shipped has no strip. Below:
  the Agent panel (the board's artifact agent; with no conversation it points whole features to **Plan
  with an agent…**, with its own button, and keeps the chat for small board changes:
  [kanban-boards](kanban-boards.md#plan-with-an-agent)), the
  columns (`BoardView.tsx`) and, when a card is open, the card panel (`CardPanel.tsx`, a
  `ResizableAside`, panel `artifacts.board-card`, 420px, 320 to 760). Esc closes the card, then the
  board. A `role="status"` live region says what moved. On a phone: [kanban-boards](kanban-boards.md#on-a-phone).
- **GitHub issues** ([kanban-boards](kanban-boards.md#sources-github-issues)): Columns and properties has a
  **Sources** tab (also More actions › Sources): add a GitHub Issues source (label, default `oide`; target
  column, never the queue), change its column, remove it; the last sync's result; the form is disabled with the
  reason when gh is missing, the project is not trusted or the board has no project. With a source, the header's
  strip shows **Sync now** (disabled with the reason, or until the 2-minute limit passes; never by the back-off after
  gh errors) and "12 issues · synced 3m
  ago" (or why it does not sync, or the last error). The card panel shows the **Issue** link ("Imported from
  #7 in owner/repo", opened in the browser), a note when the issue changed on GitHub, and **Refresh from
  issue** for cards oIDE imported (`issueSync.ts`, `useIssueSync`).
- **Columns**: 280px lanes tinted with the column colour, a header with the coloured name chip and
  count (an `h3`), **+** (new card), a **Collapse** chevron and a menu (Collapse, Rename inline, New card,
  Move left / right, the nine colours as a pick-one list, Delete column; delete asks where its cards go).
  Headers drag to reorder; an accent bar shows where the column lands. **Add column** at the end. A
  collapsed column is a 40px strip in its colour: **Expand** (chevron), the card count, while searching
  the number of its cards that match (accent), the name written vertically, and the column menu (Expand
  instead of Collapse, no Rename); see [kanban-boards](kanban-boards.md#collapsing-columns). A **right
  click** anywhere on the header (or the strip), or the Menu key / Shift+F10 on one of its buttons, opens
  the same column menu at the pointer ("Column <name> actions"); not while renaming.
- **Cards**: the column's tint over the card surface, the title as a `<button>` (opens the card), the
  chips of the properties shown on cards (option colours; text, numbers and dates plain), the
  comment count and up to two linked agents with their status dot. Above the property chips, a
  **Status** list: **Blocked** (red, "waiting for <titles>") while one of the card's blockers is
  outside the done columns, and in the queue column **Not approved** or **Changed since approved**
  (amber) on cards without a person's valid approval ([kanban-boards](kanban-boards.md#approval-by-a-person));
  no approval chip shows until the approvals have loaded. Moving a card into the queue here shows it
  approved at once. A hover / focus menu: Open, Move
  up / down, Move to <column>, Delete card (asks first, the same dialog as the card panel's Delete;
  see [kanban-boards](kanban-boards.md#deleting-cards)). Cards drag within and between columns (an accent line
  shows the drop point; a drop where it was saves nothing). **Keyboard**: Alt+←/→ move the card to
  the previous / next column (bottom), Alt+↑/↓ within the column; focus follows the card.
  **+ New card** at the bottom of each column takes titles one after another (Enter adds, Esc ends).
  A card added here and not yet saved by main shows dimmed (`aria-busy`) and can't be opened, dragged
  or moved until main answers (its id is a stand-in until then). While searching, the card menu has
  no Move up / down (the place counts cards the search hides). A **right click** on a card, or the Menu key /
  Shift+F10 on its focused title, opens "Actions for <title>" with exactly the items of its hover menu
  (`useContextMenu`, [design-system › Right-click menus](design-system.md#right-click-menus)); Move to
  <column> there moves and announces the card the same way. A card that is not saved yet opens no menu.
- **Card panel**: the title (saved on blur or Enter; an agent's new title shows unless you are
  typing), **Column** select, one row per property (select: a select with Empty; multi-select:
  toggle chips with `aria-pressed` and "Add an option…"; checkbox; text, number, date and link
  fields saved on blur / Enter, Esc puts the value back), **Edit properties**, in the queue column an
  **Approval** row ("Approved by you · <date>" in green, or "Not approved by a person" / "Changed since
  you approved it" in amber with **Approve**; Approve sends the hash of what you see as `seen` and is
  refused when the card changed meanwhile; a card moved into the queue sends its `seen` hash too, so a
  card changed meanwhile is moved but not approved), **Blocked by** (one row per blocker: its title as a link that opens
  it, its column chip and "Stop waiting for <title>"; a search box "Add a blocker: search cards by
  title…" lists the cards it may wait for, never itself, one it waits for already or one that waits
  for it; "Pick cards this one waits for." when empty; hidden at 20) and a read-only **Blocks** list,
  **Agents** (each
  linked agent with its status and a link to Focus; one no longer on the Wall can be removed),
  **Start an agent** (Spawn with the ticket, see [kanban-boards.md](kanban-boards.md)),
  **Description** (rendered Markdown with **Edit**: a textarea, Ctrl/Cmd+Enter saves, Esc cancels; a
  note when the description changed meanwhile; **Add acceptance criteria** under it while the text has
  no such heading: appends `## Acceptance criteria` and one empty `- [ ] ` item, opens the editor with
  the cursor on the item, and goes away once the heading is there, see
  [kanban-boards.md](kanban-boards.md#acceptance-criteria); paste or drop a screenshot into the text box,
  or **Add image**, to put a Markdown image of `images/<hash>.png` (alt text `Screenshot`) at the cursor, with thumbnails under the box
  and the images shown in the rendered text, large in a dialog on click, see
  [kanban-boards.md](kanban-boards.md#images)), **Comments** (author, time, text; delete on hover;
  Ctrl/Cmd+Enter posts; comments main wrote when the card followed its agent read **oIDE**, see
  [kanban-boards.md](kanban-boards.md#cards-follow-their-agents); the text is always plain text) and Delete card (asks first). Opening another card, closing the card,
  Start an agent or leaving the board with a description being edited or a comment typed asks **Discard what you
  typed?** (Keep editing / Discard).
- **Columns and properties** (`BoardSettings.tsx`): a dialog with Properties and Columns tabs.
  Properties: name (saved on blur / Enter), type (a select: changing it converts the values that
  fit; when some cards would lose a value it says how many first, with Change type / Cancel), "On cards", move up / down, delete (says how many
  cards lose a value); select options with colour, name and delete, and "New option". Columns: a line
  explaining the roles, then per column colour, name, **Role of <column>** (No role, Queue, In
  progress, In review, Done; one column per role except Done, a role given to a column leaves the
  one that had it; `set_roles`), card count, move, delete (with "Move its N cards to"). Add property (name + type) and Add
  column at the bottom.
- **Saving**: every change is a board operation sent with `artifacts.boardApply`, applied locally at
  once and replaced by main's answer; calls go in order; a refusal puts the board back with an error
  toast. An agent's change reloads the board through `artifacts.changed`. Approvals load with
  `artifacts.boardApprovals` on open and whenever its content changes, and again on `artifacts.changed` with
  `change: 'approval'` (which does not reload the artifact itself), and after a refused change; an
  answer older than a local change is dropped. History and restore work
  as for every artifact.

## Folders

[ADR 0053](../../adr/0053-artifact-folders.md). Folders are the person's own organisation of the library, kept in
oIDE's database only: never in `artifact.json`, never under `.oide/artifacts/` (a repo artifact travels by git, its
folder does not; the same reasoning as comment pins). The grid browses them, files things by drag and drop and
manages them from right-click menus (below).

- **Layout** (`FolderTiles.tsx`, pure model in `folders.ts`):
  - **Breadcrumb** above the grid (`<nav aria-label="Folder">`): `Artifacts › Clients › Acme`, every segment a real
    `<button>` (12.5px, ink-3, hover ink on raised), the current folder last in ink with `aria-current="page"`. Shown in
    a folder, while searching, and at the root once the library has a folder. A non-empty search says **Results in
    all folders** instead. A right-click (or the Menu key) on a folder segment opens that folder's own menu (as on its
    tile), so the folder you are in can be renamed, moved or deleted from there.
  - **Folder tiles** first, in their own grid row (same `minmax(220px, 1fr)` columns, `role="group"
    aria-label="Folders"`): card `#15181D`, radius 12, 60px tall, the stroke `folder` icon from `@oide/ui`, the name
    (semibold, truncated) and "N artifacts" (12px, ink-3): the artifacts in it **and below** that match the kind,
    project and search filters (`countIn`), so switching project scope keeps every folder and changes its count.
    Sorted by name without case, numbers in order ("Sprint 2" before "Sprint 10", `childrenOf`). A click selects a
    tile (selected `#1E2430` with an accent border, `aria-pressed` and `aria-selected`; Ctrl/Cmd and Shift select
    several, [Selecting several](#selecting-several)); a double-click or Enter opens it. Then the artifacts placed directly in the
    current folder (`artifactsIn`; one placed in a folder that is gone is at the root).
  - **Search** looks through every folder: no tiles, every match, and each card's second line ends with its folder
    path (the Design badge, then `· oide · Clients › Acme`, `folderLabel`). Kind and project filters apply inside the current folder.
  - **New folder** creates "New folder" in the current folder (main numbers a taken name: "New folder 2", …), clears
    the search and puts the tile in inline rename (`Folder name` field, focused and selected): Enter saves
    (`artifacts.folderRename`), Esc cancels (the folder keeps the name it was made with), leaving the field saves a
    valid name, an empty name is refused ("Give the folder a name."), and a refusal from main (a sibling's name) shows
    under the field. Focus returns to the tile.
  - **New artifact** made while inside a folder lands in it: `artifacts.place { ids: [id], folderId }` right after
    `onCreated` (shown at once; a refusal toasts and puts it back at the root).
  - **Empty states**: an empty folder says "This folder is empty." / "Drag artifacts here or create one."; a folder
    whose artifacts the filters hide says "No artifacts match"; the root keeps its wording.
- **Route**: `artifacts { folderId? }` (`stores/router.ts`). Stepping into a folder (tile, breadcrumb) is a `navigate`,
  so Back and Forward step through folders; selecting a card is a `replace` that keeps the folder. Opening an
  artifact keeps it (`artifactGrid(id, folderId)` is the step before), so Back or closing the Viewer returns to that
  folder. No `folderId` with an artifact (opened from the Wall, Focus, a notification): the artifact's own folder.
  A folder that no longer exists (Back to one deleted since) is replaced by the root, without an error.
- **Loading**: `useLibrary` reads `artifacts.folders` with the list and again on `artifacts.changed` (only the folders
  on `change: 'folders'`). A failed read keeps the last folders; the grid still lists every artifact.

### Selecting several

Filing or deleting a dozen artifacts at once (`index.tsx`, pure model in `selection.ts`):

- **Picking**: the grid's items are its folder tiles and cards, in the order shown. A click picks one (a card also
  becomes the route's `artifactId`, the **primary** the detail pane shows); **Ctrl/Cmd-click** toggles one in or out;
  **Shift-click** picks the range from the last plain or Ctrl-clicked item (the anchor; with nothing picked, the card
  shown selected), and Ctrl/Cmd+Shift adds the range; **Ctrl/Cmd+A** in the grid picks everything shown. **Esc** in the
  grid or a click on empty space clears it, and so does another folder, kind tab, project or search (`inView`). With
  nothing picked by hand, the primary card is the one shown selected. A Ctrl- or Shift-click makes the clicked card the
  primary (`primaryAfter`); a primary changed elsewhere (Show in folder, a delete) drops a selection without it.
- **Look**: a selected card or tile is `#1E2430` (`bg-selected`) with an accent border, `aria-pressed` and
  `aria-selected`; the grid (`#artifact-grid`) has `aria-multiselectable="true"`.
- **Summary**: with more than one picked, the detail pane becomes **Selection** ("4 artifacts, 1 folder selected",
  `selectionSummary`) with **Move to folder…**, **Move to parent folder** (inside a folder, not while searching),
  **Delete…** and **Clear selection**.
- **Drag**: dragging any picked card or tile drags them all (`{ artifacts, folders }` in the grid's order, drag chip
  "N items"); the drop rules are those of [Drag and drop](#drag-and-drop).
- **Menu**: right-clicking (or the Menu key, Shift+F10) a picked item opens `Actions for N items` with only **Move to
  folder…**, **Move to parent folder** and **Delete…** (Del); a right-click on an item not picked acts on it alone.
  Delete on a picked card or tile opens the same bulk Delete.
- **Move**: `MoveToFolderDialog` ("Move N items to a folder"; the folder they share disabled, none when a search's
  items sit in different folders; every picked folder and its subtree disabled), then one `artifacts.place { ids,
  folderId, via: 'menu' }` for every artifact and an `artifacts.folderMove { via: 'menu' }` per folder, with the drop's
  Undo toast. A refusal shows in the dialog.
- **Delete…** (`BulkDeleteDialog`, Dialogs.tsx): "Delete N items?" naming the first 10, then "and N more"
  (`firstNames`). Artifacts go one by one through `artifacts.delete`; any an agent is working on or that is being
  retrieved (`moveBlocked`, move.ts) is marked "skipped" in the list and skipped. Folders are deleted as from their own
  menu, with everything in them ([Deleting a folder](#deleting-a-folder)): the dialog asks `artifacts.folderContents`
  for each picked folder, its text adds "This also deletes N artifacts and M folders in the selected folders, in every
  project." and the repo note counts the picked repo artifacts and those inside; a folder holding a busy artifact is
  marked "skipped: <title> in it is busy" (main refuses it, deleting nothing). The result toast names
  the skipped ones ("Deleted 4 items. Skipped Main window v2: an agent is working on it.", `deleteResult`); a failure
  is an error toast naming it.
- **Telemetry**: no new event. A selection's move is one `artifacts.place`, so `artifacts_filed { count }` carries how
  many were filed at once ([telemetry.md](telemetry.md)); a folder's delete is still `artifact_folder_deleted`.
- **Tests**: `selection.test.ts` (toggle, range both ways and added, select all, clearing on Esc and on a view change,
  the summary, the first ten names, the delete plan and its toast) and `Artifacts.test.tsx` › "Selecting several"
  (a Shift-click range then Move to folder… is one `artifacts.place` with every id, the selected card's menu, dragging
  one picked card carries the whole selection, a bulk Delete skips a busy artifact and names it, Esc and an empty-space
  click clear, a kind tab change clears).

### On a phone

By touch there is no double click, no right button and no Ctrl key, so the grid works another way (`useTouch()`, `usePhone()`,
[phone](phone.md)). With a mouse in a wide window nothing below applies: a click selects and a double click opens.

- **Tap** opens a card or a folder. A narrow window with a mouse still selects with a click.
- **"…"** on every card and folder tile (`corner()` in `index.tsx`, `useContextMenu().openFrom`) opens the whole
  [right-click menu](#context-menus), plus **Details** on a card. It shows by touch and on a phone.
- **Details** is the detail pane as a [sheet](phone.md#side-panels-are-sheets) on a phone (`detailsFor`), with the history,
  rename, delete and Give to an agent. The browser's Back closes it.
- **Select** (in the "…" of the toolbar on a phone, a button of its own on a tablet) starts picking: a tap picks or drops a card or folder, each shows a tick (`PickMark`), and a bar at the lower
  edge (`SelectionBar`) says how many are picked and has **Move to folder…**, **Move to parent folder** (inside a folder),
  **Delete…** and **Done**. A long press opens no menu meanwhile. Back, Done, a finished move or delete, and
  another folder end it. Toasts sit above the bar (`--toast-lift`). Picking leaves the route as it is, so search results from
  different folders can be picked together; on a tablet the detail pane is away meanwhile, as it would show another artifact.
- **Moving** is by Move to folder… in the menu or the bar; dragging needs a mouse.
- **Layout** (`phoneRow` in `index.tsx`): two rows over the grid, so that the first artifact starts in the upper half of the screen.
  First the search field (in the page, not the header), **Filter**, **+ New** (its name is still "+ New artifact") and "…" with New
  folder, Research… and Select; then the kind tabs in one row that scrolls sideways. Filter shows and hides a row with the project and
  the order; while a project is chosen it has the accent colour and names it ("Filter, on: oide"), so a closed row hides nothing
  silently. Everything is 44px high and fits 360px.
- **Import** has files of the phone itself in web mode ([New artifact dialog](#layout-as-designed), *Import from files*).
- An open artifact: [below](#an-open-artifact-on-a-phone).
- **Tests**: `Artifacts.test.tsx` › "On a phone", `Dialogs.test.tsx` › "files from this device (web mode)", and
  `apps/desktop/e2e/phone-artifacts.spec.ts` (390 × 844 and 360 × 800 with touch, and a mouse at 1280px).

### An open artifact on a phone

An artifact and its Agent panel do not fit beside each other in 390px, so a phone shows one of them at a time
([phone](phone.md#parts-one-at-a-time)). A wide window is as it always was.

- **Switch** (`ArtifactPartSwitch`, `phone.tsx`): the artifact by its kind (Doc, Design, Whiteboard, Board, Record) or **Agent**.
  It opens on the artifact, unless a link asked for the agent or a conversation waits for an answer: then that conversation is
  shown with its question. A conversation that starts to wait later only gets the "!" on Agent. Agent also counts comments not sent.
- **Three rows at most** stand over the content: the header, the switches and the tools. The view switch (Preview, Code, …) shares the
  row of the part switch (`views`) and scrolls sideways in the room that is left; it goes while the agent shows. The row of tools
  takes no height in a view without tools. A board has no views, so its switch takes the full width.
- Which part shows is `agentPart` in `feedbackStore.ts`. `setPanelOpen(artifactId, open)` sets it on a phone and leaves
  `panelOpen` alone, so a wide window keeps the panel as the person left it. Both parts stay mounted: half-typed text,
  attached files and unsaved edits are still there after a look at the other.
- **Header**: Back is its icon, then the title, **Save** only when there is something to save, and "…" with all the rest (Plan the
  build, a research record's hand-over buttons). The strip wraps instead of cutting its text.
- **Tools** are rows that scroll sideways (`PHONE_TOOLS`), and the content goes from edge to edge (`PHONE_EDGES`), a whiteboard too.
- **Files** and a doc's **Outline** are sheets (`components/Sheet.tsx`); picking something closes them.
- **History** has a Version select instead of the list beside it. **Compare** has From and To on a row of their own; code starts
  Inline (`startingCodeLayout`), designs on Overlay, and a layout picked there is not remembered for wide windows.
- **The source editor** and Compare's code diff (`VersionDiff.tsx`) have 16px text by touch (`textSize` in `monaco/setup.ts`), or an
  iPhone zooms the page; their other options are those of a wide window, and a doc's lines wrap everywhere.
- **Agent**: a conversation's × always shows by touch, Enter makes a new line, and the message box with the ask above it stays at the
  lower edge, above the keyboard (`usePhoneDock`, as in Focus). The box for a new conversation does the same.
- A board has the switch too. Its header, status rows and cards: [kanban-boards](kanban-boards.md#on-a-phone).
- A design's tools, panels, comments and canvas: [below](#a-design-on-a-phone).
- **Tests**: "On a phone" in `AgentPanel.test.tsx` and `Editors.test.tsx`, and `apps/desktop/e2e/phone-artifact-viewer.spec.ts`.

### A design on a phone

A person taps an element, says what should change and sends it, or changes its colour and text themselves, with the element in
view. What follows the finger holds on any touch screen; what follows the width holds on a phone only
([phone](phone.md)). With a mouse in a wide window nothing below applies.

- **Preview tools** are one row that fits 360px: Files, the size as a `Select`, Layers, Select and Comment (icons), and "…"
  (`PhonePreviewMenu.tsx`) with Landscape, Check and the Insert tools. The row goes while the keyboard is open.
- **Design and Layers are [half sheets](phone.md#side-panels-are-sheets)**, one at a time, each with a button to the other. An element
  tapped opens Design, or stays a row in Layers when that is open. Saving loads the page anew, which closes Design.
- **The chosen element stays in view**: the preview asks the frame for it (`oide-show`, with what the comment form covers), and the
  picker scrolls it there again when a sheet or the keyboard changes the height, until the person moves the page. Under the last
  element of a page the picker adds the room this takes. On the Canvas the view moves instead (`revealRect`).
- **Text**: "Edit text" is a button right under the selected element, and the text is edited in the page. A field in the panel would
  be wrong: the text the frame reports is shortened.
- **The comment form** lies along the lower edge of the preview, above the keyboard. A pin's number is 22px to look at and 44px to
  tap, at any zoom (`scale` in `oide-pins`). "N comments to send" under the preview opens the Agent part, where Send is.
- **Canvas**: one finger moves it wherever it goes down, two zoom around their middle (`pinchView`). The frames take no touch of
  their own; a tap is passed on to the one under it (`oide-tap`): it chooses the element there or opens a pin's comment.
- **A frame has one button by touch, its "…"**, always visible, with Open in Preview, the sizes and Remove. With a tool on and zoomed
  out it is as low as the gap above it, so that it does not take taps meant for the frame above. The hidden buttons a mouse finds on a label
  take no click before they show.
- **Layers**: a row's eye and "…" always show. Rows and Assets are not dragged; their menus move and insert.
- **Variations** are one below the other.
- **With a mouse only**: measuring with Alt, the handles for size, padding and gaps, dragging elements, Layers rows and frames, and a
  frame's right edge (its menu has Custom width).
- **Tests**: "by finger" in `Canvas.test.tsx`, `canvasModel.test.ts` and `artifact-picker.test.ts`, "a design" under "On a phone" in
  `AgentPanel.test.tsx`, and `apps/desktop/e2e/phone-design.spec.ts` (390 × 844, 360 × 800, 390 × 420, and a mouse at 1280px).

### Drag and drop

Filing by dragging (`useGridDrag.ts`, pure rules in `dragMove.ts`):

- **Sources**: artifact cards (not while searching) and folder tiles are `draggable`; one of several selected drags
  them all ([Selecting several](#selecting-several)). A drag carries the custom type
  `application/x-oide-artifacts` with `{ artifacts: id[], folders: id[] }`, `effectAllowed: move`, and a drag image: a
  small card chip (card `#15181D`, accent border, radius 8) with the title, or "N items".
- **Targets**: a folder tile; every breadcrumb segment but the current folder (how things move up to a parent or to
  `Artifacts`, the root); an **Up to <parent>** zone (dashed, arrow-up icon) shown above the grid only while dragging
  inside a folder; and the grid of the folder shown, so a drag that opened a folder by hovering can land in it (not
  while searching).
- **Highlight**: a target a drag hovers and accepts shows a 2px accent outline (`data-drop-over`). **Refused** drops never
  highlight and set `dropEffect: none` (the `not-allowed` cursor): a folder onto itself or one of its descendants
  (`isDescendant`), or anything onto the folder it is already in (`movesOnto`; of several things, only those not
  already there move). A target never lets an internal drag through to the grid behind it.
- **Auto-open**: hovering a folder tile or a breadcrumb segment that would take the drop for 700 ms (`AUTO_OPEN_MS`)
  opens it (a `navigate`), so a drag reaches a nested folder. The drag survives its card leaving the page (the
  `dragend` listener is on the node itself).
- **On drop**: shown at once (`applyMove`), then `artifacts.place { ids, folderId | null, via: 'drag' }` for the
  artifacts and `artifacts.folderMove { id, parentId | null, via: 'drag' }` for each folder. A success toast says
  "Moved <title> to <folder>" (the root is "Artifacts") with **Undo**, which puts everything back where it was
  (`originOf` / `applyOrigin`; one `place` per former folder, a `folderMove` per folder, no `via`). A refusal is an
  error toast ("Couldn't move … to …: <reason>") and the folders are read again.
- **Files from the computer stay separate**: `useFileDrop` (`drop.ts`, `isFileDrag`) ignores any drag carrying the
  internal type, even one that also lists `Files`, so "Drop files to make an artifact…" never shows for an internal
  drag; a drop of files still opens New artifact › Files.
- **Telemetry**: `artifacts_filed { via: drag }` (existing) and `artifact_folder_moved { via, to }` for a folder
  move carrying `via` ([telemetry.md](telemetry.md)); Undo sends neither.
- **Tests**: `dragMove.test.ts` (payload, refusals, apply and undo), `drop.test.ts` (an internal drag is ignored, files
  still show the overlay), `Artifacts.test.tsx` › "drag and drop" (a card onto a tile calls `artifacts.place` with the
  drag image and outline, a breadcrumb segment moves it up and the root's takes it out, Up to <parent>, a folder onto a
  folder calls `artifacts.folderMove`, Undo for both, a folder onto itself or its descendant and anything onto its own
  folder refused with no call, no file-drop overlay for an internal drag, auto-open after a hover, a refusal's error
  toast) and `e2e/artifact-folders.spec.ts` (two folders made with New folder, an artifact dragged into one, that
  folder into the other, the artifact back to the root by the breadcrumb, all of it after a restart).

### Context menus

Right-click menus on the grid (`index.tsx`, the shared `ContextMenu` through `useContextMenu` from `@oide/ui`, as the
Files tree does: [design-system › Right-click menus](design-system.md#right-click-menus)). Each opens on a right click,
the Menu key and Shift+F10, and gives focus back to its card or tile on Esc.

- **Artifact card** (`Actions for <title>`; opening it selects the card first): **Open**, **Give to an agent…** (the
  detail pane's action: Spawn with it attached), separator, **Rename…** (F2), **Move to folder…**, **Move to parent
  folder** (only when the artifact sits in a folder: to that folder's parent, or the root), **Move to repository… /
  Move to Personal…** (`moveMenuItems`, move.ts: disabled with its reason as the item's title while an agent works on
  it or it is being retrieved; absent for a linked artifact with no files), separator, **Copy artifact id**, **Show in
  folder** (search results only: clears the search and opens its folder with the card selected), separator,
  **Delete…** (danger, Del). Rename, Move and Delete open the same `RenameDialog`, `MoveArtifactDialog` and
  `DeleteDialog` as the detail pane, for the right-clicked artifact (its list meta until its detail loads).
- **Folder tile** (`Actions for the folder <name>`): **Open**, **New folder inside** (steps into it, the new tile in
  inline rename), **Rename** (inline, F2), **Move to folder…**, **Move to parent folder** (a subfolder only:
  `artifacts.folderMove` to its grandparent), separator, **Delete folder…** (danger, Del): `DeleteFolderDialog`
  ([Deleting a folder](#deleting-a-folder)). The breadcrumb's folder segments open the same menu.
- **Empty grid space** (`Artifacts`; not over a card, tile or control): **New artifact…**, **New folder**.
- **Move to folder…** (`MoveToFolderDialog`, Dialogs.tsx): a search field (`combobox`) over a tree (`listbox`
  "Folders", indented by depth) with **Artifacts (root)** first and a **New folder** button (a name field, made inside
  the picked folder or the root, then picked). Disabled: where it is now, and for a folder the folder itself and every
  folder below it (`subtreeOf`). A search keeps the parents of a match (`folderTree`) and picks the first match; arrow
  keys move the pick over the enabled rows, Enter (or a double-click) moves, Esc closes. A refusal from main shows in
  the dialog, which stays open. An artifact is filed with `artifacts.place { via: 'menu' }`, shown at once (a refusal
  puts it back); moving the selected card out of the folder shown keeps the grid where it is.
- **Keyboard**: on a focused card F2 renames and Delete asks to delete; on a focused tile F2 starts the inline rename
  and Delete asks to delete the folder. The keys are handled on the card or tile, so typing in the search box never
  triggers them.
- **Telemetry**: `context_menu_opened` with `surface` `artifacts_card`, `artifacts_folder` or `artifacts_grid`.
- **Tests**: `Artifacts.test.tsx` › "Folders" › "Right-click menus" (the card menu's items and each one's dialog or
  command, Move to parent folder absent at the root, Show in folder only while searching, Move to folder… filing it,
  Move to repository disabled with its reason while an agent works, the folder menu with the Delete confirmation's
  counts, repo note and titles and `artifacts.folderDelete`, deleting the folder you are in from its breadcrumb (goes to
  its parent), a deleted artifact's draft, design edits and remembered Viewer cleared, Rename and New folder inside, a subfolder's moves, the empty-space menu,
  Shift+F10 and the Menu key, F2 and Delete on the focused card or tile and not in the search box),
  `Dialogs.test.tsx` › "MoveToFolderDialog" (the tree and the current folder disabled, filtering, disabled
  descendants and arrow keys, the root, New folder, a refusal and Esc), `Dialogs.test.tsx` › "DeleteFolderDialog" (an
  empty folder, counts and the first 10 titles, the repo note, the button disabled while busy) and `folders.test.ts`
  (`folderTree`, `subtreeOf`, `folderDeleteText`, `repoRemovalNote`, `folderDeleteLabel`).

- **Data model** (migration 15, `packages/store/src/artifact-folders.ts`, `Store.artifactFolders`):
  `artifact_folders (id, name, parent_id → artifact_folders, created_at, updated_at)` and
  `artifact_folder_items (artifact_id PK → artifacts ON DELETE CASCADE, folder_id → artifact_folders)`.
  An artifact sits in at most one folder; no row is the root. Deleting an artifact (or a rescan dropping one whose
  folder is gone) drops its row. `artifacts.move` and `artifacts.rename` keep the id, so the artifact keeps its folder.
- **Rules** (`ArtifactFoldersRepo`, `ARTIFACT_FOLDER_LIMITS`): library-wide, not per project (a project scope still
  shows every folder; counts follow the filters). At most 8 deep (a top-level folder is depth 1) and 500 folders.
  Names are trimmed, 1–100 characters and unique among siblings without case: `create` gives a taken name ` 2`,
  ` 3`, …; `rename` and `move` refuse it (`conflict`). `move` refuses a cycle and anything past the depth.
  `subtree` lists a folder's folders (deepest first) and the artifacts placed in them; `deleteEmpty` deletes them
  deepest first, keeping any that still hold something ([Deleting a folder](#deleting-a-folder)).
- **Protocol** (`ArtifactFolder { id, name, parentId?, createdAt }`, `ArtifactFolders`, `ArtifactFiledVia`):
  `artifacts.folders` → `{ folders, placement: Record<artifactId, folderId> }`, `artifacts.folderCreate { name,
  parentId? }`, `artifacts.folderRename { id, name }`, `artifacts.folderMove { id, parentId | null }`,
  `artifacts.folderContents { id }` and `artifacts.folderDelete { id }` → `{ deletedArtifacts, deletedFolders, failed }`
  ([Deleting a folder](#deleting-a-folder)) and `artifacts.place { ids (1–500), folderId | null,
  via?: drag | menu }`. Each change sends `artifacts.changed { change: 'folders' }`; a refused one sends nothing.
  Unknown artifact ids refuse the whole `place` with `invalid_input`; an unknown folder is `not_found`. `ArtifactMeta`
  is unchanged.
- **Telemetry** ([telemetry.md](telemetry.md)): `artifact_folder_created { nested }`, `artifact_folder_deleted
  { artifacts, subfolders, failed }` (what a delete took with it) and `artifacts_filed { count, via, to }` (only when `via` is given), observed in main.
  Never names or ids.
- **Tests**: `folders.test.ts` (sorting with numbers, paths, descendants, cycles, filtered counts, `artifactsIn`),
  `Artifacts.test.tsx` › "Folders" (tiles before artifacts and counts following the project, double-click and Enter
  open a folder, the breadcrumb back to a parent, Back and Forward through folders and a deleted folder falling back
  to the root, an opened artifact keeping its folder, search across folders with paths and the empty folder, New
  folder in rename mode with Enter, Esc, an empty and a taken name, a numbered name, a new artifact landing in the
  folder), `stores/router.test.ts` › "folders", `packages/store/test/artifact-folders.test.ts` (create, nesting, names, cycle and depth, delete,
  place, cascade, move to the repo), `main/handlers/artifacts.test.ts` › artifact folders (every command, refused
  input, the event, `artifact.json` after a move) and `main/telemetry/observers/artifacts.test.ts`.
- **Agents** (ADR 0053 amendment 2026-12-14): `artifacts_list` shows each artifact's folder path and `artifacts_create`
  takes `folder` (made where missing with `ArtifactFoldersRepo.ensurePath`); agents never move, rename or delete
  folders. See [mcp-server.md](mcp-server.md) and [artifacts.md › MCP tools and agents](artifacts.md#mcp-tools-and-agents).

### Deleting a folder

[ADR 0053 amendment 2026-12-15](../../adr/0053-artifact-folders.md#amendment-2026-12-15-deleting-a-folder-deletes-what-is-in-it):
deleting a folder deletes its subfolders and every artifact placed in any of them, **in every project**, not only
what the screen's filters show. It cannot be undone, so the confirmation says exactly what goes.

- **Preflight** (`artifacts.folderContents { id }` → `{ artifacts, folders, repoArtifacts, titles (first 10), busy:
  [{ id, title, reason }] }`): main counts the whole subtree (`ArtifactFoldersRepo.subtree`) across every project. An
  artifact is busy while it is being retrieved or one of its agents is on a turn (main's `WORKING` set, the rule of
  `artifacts.move`).
- **`DeleteFolderDialog`** (Dialogs.tsx), titled "Delete <name>?": an empty folder gets that question alone and a
  **Delete folder** button. Otherwise "This deletes N artifacts and M folders in it, in every project. This cannot
  be undone." (`folderDeleteText`), the first 10 titles (`To delete`), then "and N more"; with repo artifacts, "K are
  in a repository: their removal waits in Source Control until you commit it." (`repoRemovalNote`). The danger
  button reads **Delete folder and N artifacts** (`folderDeleteLabel`). While anything is busy the button is
  disabled and the busy artifacts are listed (`Busy`) with why ("being retrieved", "<agent> is working on it"). A
  refusal from main shows in the dialog and the counts are asked again.
- **`artifacts.folderDelete { id }`** → `{ deletedArtifacts, deletedFolders, failed: [{ id, title, reason }] }`:
  refused with `busy` (deleting nothing) while anything in the subtree is busy. Otherwise every artifact goes through
  the same path as `artifacts.delete` (`ArtifactStore.delete`: versions, pins and uses go; its artifact agent is
  stopped and archived; a repo artifact's folder removal waits in Source Control), then the folders, deepest first
  (`ArtifactFoldersRepo.deleteEmpty`). An artifact that fails is reported in `failed`; the ones already deleted stay
  deleted, and every folder that still holds something (the failed artifact's folder and those above it) is kept.
  Each artifact sends `artifacts.changed { change: 'deleted' }`, the folders one `{ change: 'folders' }`.
- **After a delete** (index.tsx, `afterFolderDelete`): each deleted artifact's drafts and Design panel edits are
  cleared (`useArtifactDrafts.clear` / `setDesign(id, null)`, as `DeleteDialog` does), a remembered Viewer of one is
  forgotten (`lastOpenId`) and a route naming one drops it (closing its Viewer). When the folder shown was inside the
  deleted tree, the grid goes to the deleted folder's parent. The toast says "Deleted <name> and N artifacts", or an
  error toast names each artifact that failed and why.
- **Telemetry**: `artifact_folder_deleted { artifacts, subfolders, failed }`: count buckets of what went with it, and
  whether an artifact failed ([telemetry.md](telemetry.md)). Never names, titles or ids.
- **Tests**: `main/handlers/artifacts.test.ts` › artifact folders (`folderContents` counting the subtree in every
  project, repo artifacts, the first 10 titles and the busy ones; a nested folder with Personal and repo artifacts of
  two projects deleted with its subfolders, their `artifact.json` folders gone from both places and their pins
  dropped; one busy artifact refusing the whole delete; a failed artifact keeping its folders and reported in
  `failed`), `packages/store/test/artifact-folders.test.ts` (`subtree`, `deleteEmpty`), `Dialogs.test.tsx` ›
  "DeleteFolderDialog" and `Artifacts.test.tsx` › "Folders" (the menu's delete, the folder you are in, the deleted
  artifact's drafts, bulk delete counting a picked folder's contents and skipping one with a busy artifact).

### Sort and the last folder

- **Sort** (`<select>` labelled "Sort", right of Project): Last edited (default, newest first), Name (A to Z, without
  case, "Sprint 2" before "Sprint 10"), Kind (the tabs' order, then by name), Created (newest first). Ties go by id, so
  the order never depends on how main listed them. `sortArtifacts` in `model.ts`. It orders the current folder's cards
  and search results alike; folder tiles always come first, by name (`childrenOf`).
- **Kind tab counts**: each tab shows how many artifacts it would show here: the project and search applied, in the
  current folder (every folder while searching). `kindCounts` in `model.ts`. Folder tiles' counts follow the filters
  as before.
- **Remembered view** (`viewStore.ts`, localStorage `oide.artifacts.view`, like `previewSizeStore.ts`): `{ sort,
  folderId }`. The folder is written once folders have loaded, whenever the folder shown changes. Coming back from the
  rail or Ctrl+K (an Artifacts route naming no folder and no artifact, and not a Back or Forward step) replaces the
  route with the remembered folder; one deleted since falls back to the root (the gone-folder rule above). A route
  naming an artifact opens that artifact's folder instead, and that becomes the remembered one. Back to a root step
  stays at the root.
- **Telemetry**: none. The order is a view preference on this computer; no product question needs it yet.
- **Tests**: `model.test.ts` › "sortArtifacts" (each order, tie by id, input order and the input left unchanged) and
  "counts each kind tab"; `Artifacts.test.tsx` › "Sort and the folder shown last" (sorting with folders first and in
  search results, remount from the rail and after a restart restoring folder and sort, Back to the root staying
  there, a deleted remembered folder, a route naming an artifact, tab counts in a folder).

## Data flow

| What | IPC |
| --- | --- |
| Grid | `artifacts.list({})`, then `artifacts.uses({ ids })` (one call for all use lines); both reload on `artifacts.changed`, and only the latest of overlapping loads is applied (an older list, read while an import's files were checked, can resolve after a rename's) |
| Detail | `artifacts.get({ id })` (meta, content, uses, versions), reloaded on `artifacts.changed` for that id |
| Design preview | `artifacts.previewUrl` → `oide-artifact://<id>/<entry>` in `<iframe sandbox="allow-scripts">` (opaque origin, main serves it with a no-network CSP except the sites the user allowed). When the page is blocked from an https site, the open view shows a bar over the preview, *This preview wants to load content from `<host>`*, with Deny, Allow once (this view) and Always allow (every artifact; Settings › Privacy lists them), then reloads the frame ([ADR 0032](../../adr/0032-artifact-previews-ask-before-loading-from-a-site.md)). The detail pane and grid thumbnails never ask. Main returns the **entry's** URL, so relative links to CSS, images and other pages of a multi-file design work. React designs (`entry: App.jsx`) use the same URL: main serves a generated page that runs the bundled offline runtime, under the same no-network CSP. A past version shown from History loads `artifacts.previewUrl { id, version }`, its snapshot served read-only (`oide-artifact://<id>/__oide/v/<n>/…`, [ADR 0048](../../adr/0048-serve-past-artifact-versions-read-only.md)), so multi-file and React versions render as they looked. Without a URL (dev mock, or main refuses the version), **HTML** goes in through `srcdoc` with `sandbox=""` (no scripts; relative files don't load). **React source never goes into `srcdoc`** (`looksLikeReact` on the content): the frame shows a notice ("v1 of a React design can't be previewed here. Use Compare to see its code." for a past version, "React designs preview in the desktop app." without a URL). |
| Design draft preview | Code and the Files panel's editor: `draftStore.ts` `usePreviewDraftPush` sends each design file's unsaved text with `artifacts.previewDraft { id, path, content }` about 400 ms after typing stops (`PREVIEW_DRAFT_DEBOUNCE_MS`; the same text for the same version is not sent twice), and `content: null` at once on Save, Discard, Use theirs, switching files and closing the view. After main takes a draft, `usePreviewDrafts` bumps the artifact's number; the Viewer's `DesignCommentPreview` passes it to `DesignFrame` as `draft`, which loads `artifacts.previewUrl { draft: true }` (`oide-artifact://<id>/__oide/draft/<entry>`; only the entry's Preview: Canvas frames, another page opened in Preview and past versions stay saved) and reloads on each number. The picker posts `oide-scroll` { x, y } as the page scrolls; when the reloaded page's picker is ready the frame posts `{ type: 'oide-scroll-to', x, y }` back (`useKeptScroll`). Main drops drafts on every new version, so while edits stay unsaved the renderer sends them again for the new version |
| Doc preview | `marked` → DOMPurify (no `script`, `style`, `iframe`, `form`, `style=`); then colour values (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, `rgb()`/`rgba()`, `hsl()`/`hsla()`) in text, inline code and table cells get a colour swatch before them (`lib/colourSwatches.ts`, a pass over the sanitised HTML): an 11 px `aria-hidden` square titled with the value, bordered in the text colour so white, black and the page colour show in any theme, over a checkerboard when the colour has alpha; its only style is `--oide-swatch:#rrggbbaa` built from the parsed numbers. None inside `<pre>` or links, and none for `#123`/`#1234` (issue numbers; `#000` is black) or `#fix-this`. Clicking a swatch copies the value ("Copied #…" toast); link clicks never navigate the window, https links go to `shell.openExternal` |
| Whiteboard preview | Read-only SVG render of the Excalidraw JSON (`Whiteboard.tsx`: rectangle, ellipse, diamond, line, arrow, freedraw, text) so the detail pane never loads Excalidraw. Colours are stored as Excalidraw stores them (light theme) and drawn through Excalidraw's dark-theme filter (`invert(93%) hue-rotate(180deg)`), so it matches the editor |
| Open | Editors per kind (above). Save → `artifacts.save({ id, content, note: 'Edited by you', baseVersion })`, a new numbered version; for an artifact of several files `artifacts.writeFiles({ id, files: [{ path: entry, encoding: 'utf8', data }], note, baseVersion })`, so the other files stay as they are. Whiteboards save `serializeAsJSON(elements, appState, files, 'local')`; selecting, zooming and panning are not edits (the first serialisation after loading is the baseline). Esc / Artifacts goes back, with a "Discard your changes?" confirm when dirty |
| Agent writes while open | `artifacts.changed` reloads `artifacts.get`; loads overlap (two writes in a row), so only the latest one started is applied (`useDetail` in `index.tsx`): an older reply resolving last would leave the Viewer on the older version. A newer version the viewer did not save itself: with no unsaved edits it is loaded (Excalidraw remounts with it) and a blue status bar says "Updated by <agent> agent · v5" with See changes (v4 → v5) and Dismiss; with unsaved edits the edits stay and an amber alert says "<Agent> saved v5 while you were editing" with Compare (theirs vs yours), **Keep mine** (saves yours as v6 on top, `baseVersion: 5`, note "Edited by you over v5"; v5 stays in History) and **Use theirs**. A save refused with `conflict` (the event not seen yet) opens the same banner. Decision logic: `liveDecision` in `model.ts`. A newer version that left the entry unchanged (an agent wrote another file) is taken quietly: no reload, no conflict. A version whose entry moved to another file reloads the editor from the new entry |
| Files panel | `artifacts.files({ id })` on open and on each new version; `artifacts.readFile({ id, path })` for the selected file. A text file saves with `artifacts.writeFiles({ id, files: [{ path, encoding: 'utf8', data }], note: 'Edited <path>', baseVersion })`. Same live rules as the entry (`useArtifactFile`): someone else's version that changed this file is loaded when there are no edits ("Updated by <agent> agent · v5", Dismiss) and becomes an amber "<Agent> saved v5 with changes to site.css while you were editing it" banner with **Keep mine** (`baseVersion: 5`, note "Edited site.css over v5") and **Use theirs** when there are; a version that didn't change it is taken quietly; a `conflict` refusal reads the latest and opens the banner. **Open on this page** → `artifacts.writeFiles({ id, entry: path, note: 'Opens on <path>', baseVersion })` (no file changes) |
| Retrieval | The card line and the retrieval block read `meta.retrieval` (`activeRetrieval`, `retrievalLine` in `model.ts`) and the agent from the agents store (`retrieval.agentId`). Update and Retry → `artifacts.refresh({ id })`; `needs_project` → the inline project select, then `artifacts.refresh({ id, projectId })`; `busy` → "An agent is already retrieving it." Cancel → `artifacts.cancelRetrieval({ id })`. Open agent → `navigate('focus', { agentId })`. Main's answer updates the pane at once; `artifacts.changed` (change `retrieval`, or `saved` when the files land) reloads the grid and the detail like any change. A finished first retrieval in the open view replaces the block with the editors |
| Export (design) | The viewer's More menu (`exportDesign.ts`), on the desktop, and in web mode only when the server has a headless Chromium (`webDesignExport()`, the marker's `data-export`; then just **Download PNG**, **Download full page PNG** and **Download PDF**, which come back as `download` and are saved by the browser through `downloadExport`, toast "Downloaded pricing.png"), for a design with files that is not an extension type and not being retrieved. Items: **Export PNG** with the size as its hint (`previewExportSize`: the Size's width, or Fit's, by the frame's CSS height; 1280 × 800 before the frame has laid out), **Export PNG at 2×** (hint: twice the size; `scale: 2`), **Export full page PNG**, **Export PDF** (the whole page as one PDF page), **Copy as image** (PNG at the Preview's size), **Save files to a folder…**. While the Preview shows a variation or another page (`previewPage`), the image and PDF items export it (`page`) and name it ("Export bold PNG", `exportPageOf`). Each → `artifacts.export({ id, format, width?, height?, fullPage?, page?, scale? })`; main shows the native save or folder dialog itself (the renderer never gives a path) and renders the saved version. With unsaved edits each item's hint says "Exports v7, without your unsaved changes", and choosing one opens "Export without your unsaved changes?" (Cancel, **Export v7**, and **Save and export** when one Save covers every edit and no conflict is open). One at a time (the items are disabled while one runs). At once: a sticky "Exporting <title> as PNG…" toast and a spinner on More actions. Done: toast "Saved pricing.png" with **Show in folder** (`artifacts.revealExport` with the `path` main answered), "Copied <title> as an image" or "Saved 3 files of <title> to pricing (2)" (Show in folder too); a cancelled dialog says nothing; a failure toasts "Couldn't export <title>: <reason>". See [artifacts](artifacts.md#export) |
| Rename | Detail pane or the viewer's More menu → dialog (title selected, 1 to 200 characters, `aria-invalid` on error) → `artifacts.rename`. Only the title changes |
| Move | The viewer's (or board's) More menu → `MoveArtifactDialog` → `artifacts.move({ id, location, projectId? })` (projectId only when a Personal artifact with no project picks one) → toast (Commit → `artifacts.commit` after a move to the repository). See Open above and [artifacts](artifacts.md) |
| Delete | Trash icon or More menu → "Delete <title>?" confirm (repo: "deletes its folder in .oide/artifacts/ and all N versions; copies you committed stay in git history"; personal: "can't be undone"; no files yet: "It has no files yet. This can't be undone.") → `artifacts.delete`, toast, next artifact selected. An `artifacts.changed` with `change: 'deleted'` for the open artifact closes it quietly |
| Give to an agent | `navigate('spawn', { projectId, context: [{ kind: 'artifact', id, title }] })`; Spawn pre-fills its context chips from `route.params.context` |
| Open in claude.ai / Open in Figma | `openLinkOf(importedFrom)`: an https link on claude.ai (`canOpenClaudeLink`) or a Figma frame link on `www.figma.com` (`canOpenFigmaLink`, ADR 0047); `shell.openExternal` (main allows `www.figma.com` exactly, not its subdomains). Hidden for claude.site imports: that host is not on the external-link allow-list, since anyone can publish there |
| Agents using it | Uses grouped per agent: "writes" if it ever wrote or created, else "reads"; status dot and title from the agents store; click → Focus |
| History | `versions` newest first: "v4 · edited by you · 11:20", "v3 · Window shell layout agent · added a focus view · 10:52". Click a past version → `artifacts.readVersion` (its entry's text, the fallback and what Restore hands back) and the frame loads `artifacts.previewUrl { id, version }` (that version's files served read-only, so its CSS, images and React render; no Comment or Select on it) → "Viewing v2 (current is v4)", **Restore** (`artifacts.restore({ id, version, baseVersion })`: the whole snapshot, every file and the entry it had, becomes a new version noted "Restored v2"; toast "Restored v2 as v5") and **Back to latest**. Compare still diffs the entry's text (`readVersion`). **What changed** (designs, for the planner): `artifacts.designChanges { id, from, to? }` (`to` defaults to the current version; main's `design-changes.ts`) lists what changed between two kept versions: the notes of every version in (from, to] oldest first (author, date), the files added, removed and changed between the two snapshots, a line diff per changed text file (`line-diff.ts`, shared with Send the changes), only the differing span of a changed line over 300 characters (`…color:#1f6feb…` → `…color:#0b5cd5…`), and binary files (images, fonts) listed with their sizes, never diffed. It returns the counts (`versions`, `files`, `added`, `removed`) and the Markdown an agent reads (`formatDesignChanges`: summary line "v30 → v36: 6 versions, 4 files changed, +38 −21 lines", notes, file list, a section per diff; past 40,000 characters the diffs that do not fit are left out, saying so, `cut: true`). A `from` that is no longer kept ([ADR 0051](../../adr/0051-artifacts-keep-their-newest-n-versions.md)) is not refused: the changes are listed from the oldest kept version after it, `notKept` names the version asked for and the text says "v3 is no longer kept; showing changes from v5." under the summary line. `from` ≥ `to`, a `to` that is not kept, no kept version between them, and an artifact that is not a design are refused with `invalid_input` |
| Fix a broken import | `FixImportPanel`: **Retrieve with an agent** → `artifacts.refresh` (as above). **Choose files…** → `dialog.pickArtifactFiles({ folder: false })`, then `artifacts.importFiles({ filePaths, url: importedFrom (only a link `classifyDesignLink` accepts), title, projectId, location })`, then `artifacts.get` and `artifacts.delete` of the empty import only if it is still the same broken version (an agent may have written it meanwhile); the new artifact is selected |
| New artifact › Import from a claude.ai or Figma link | `artifacts.importLink({ url, title?, kind?, projectId, location })` (`kind: 'design'` for a Figma frame). Main creates the artifact at version 0 with `retrieval.status: 'retrieving'` and starts an ordinary agent in the project (on the Wall, queued behind Max running); oIDE never downloads claude.ai content itself. The dialog closes, the new artifact is selected and shows its retrieving state, and a toast says "Retrieving <title> with an agent. You can follow it on the Agents screen." |
| New artifact › Import from files | `dialog.pickArtifactFiles({ folder: false })` (several files, any type) or `({ folder: true })` (one folder); main registers the picks. Dropped files go through the preload drop bridge (`window.oide.attachDropped`, `drop.ts`, at most 50): non-image files come back by path (main registers them as picked); images come back inline with no path, so they are added right after the import with `artifacts.writeFiles({ id, files: [{ path: name, encoding: 'base64', data }], baseVersion, note: 'Added the dropped images' })`; a dropped folder is refused ("Use Choose a folder… instead"). Then `artifacts.importFiles({ filePaths, folderPath?, entry? (Opens on, when there are several pages), url? (Came from), title?, kind?, projectId?, location })`. Outside the desktop app (dev mock) a drop says "Dropping files needs the desktop app. Use Choose files… instead." |
| New artifact › Create | `artifacts.create({ title, kind, projectId?, location })` |
| New artifact › Create with Start from | `artifacts.create({ title (typed, or `derivedDesignTitle`), kind: 'design', projectId, location, from: 'reference' \| 'sketch' })`, then, with images, `artifacts.writeFiles({ id, files: [{ path: 'references/<name>', encoding: 'base64', data }], baseVersion, note: 'Kept the reference image(s)' })`, then `artifacts.startAgent({ id, projectId, text: referenceBrief(…) + referencesNote(paths), attachments? })` (`startDesign.ts`, `keepReferences`); the list reloads and `openArtifactAgent(id, agentId)` opens it on the Agent panel |
| New artifact › Figma connector check | `artifacts.figmaConnector({ projectId?, refresh? })` → `{ state: 'connected' \| 'needs-auth' \| 'failed' \| 'missing' \| 'unknown', server? }`. Main (`services/figma-connector.ts`) runs the user's own `claude mcp list` (agent env allow-list, no model call; oIDE reads no MCP config or credential file) in the project's folder when it is trusted, else the home folder (so an untrusted project's `.mcp.json` servers are never started), parses it (`parseMcpList` in agent-core) and picks a Figma server (`isFigmaServer`: named for Figma, `figma.com`, or the desktop app's `127.0.0.1:3845`), connected first. Kept two minutes per folder (`connected` and `missing` only); `refresh` asks again; checks of one folder share a run. Telemetry `figma_connector_checked` |
| Whiteboard › Turn into a design… | `whiteboardPng(saved JSON)`, then `artifacts.create({ title: '<whiteboard> design', kind: 'design', projectId, location, from: 'whiteboard' })` and `artifacts.startAgent({ id, projectId, text: whiteboardBrief(…), attachments: [png] })`; opened the same way |
| Agent panel | The live conversations from the agents store (`summary.artifactId`, not archived; `artifactAgentOf` with the selection from `feedbackStore`). First message → `artifacts.startAgent({ id, text, mode, model: { model, effort? }, projectId? (after needs_project), attachments? })` → the `AgentSummary` (applied to the store at once; `agents.summary` follows). Main starts it with `workIn: 'artifact-folder'`, titled from the first line of its first message (at most 60 characters; "Edit <title>" without words), taking no Max running slot, alongside the artifact's other live conversations; it edits only this artifact through oIDE's MCP artifact tools, so each change is a new version that reaches the Viewer as an ordinary agent write (`artifacts.changed`). Errors: `needs_project` (inline project select), `busy` (it has `MAX_LIVE_ARTIFACT_CONVERSATIONS` live conversations, or a retrieval is writing it), `not_found`. Later messages: Focus's `Composer` → `agents.send`. Transcript: `agents.events` (500 newest, older on scroll) plus the live tail. Model / effort → `agents.setModel({ agentId, model, effort? })` (applies from the next message; main emits `model-changed`, so the summary's `model` / `effort` update at once; `conflict` for a custom model). Mode → `agents.setMode`. Compact → `agents.compact`. Stop → `agents.stop`. Commit (repo artifacts with uncommitted files, disabled while the agent works) → `artifacts.commit({ id, agentId })`, state from `artifacts.repoState` ([ADR 0026](../../adr/0026-artifact-agents-end-ready-for-review.md)). New conversation → `agents.stop` when it works (after asking), then `agents.archive` (`startNewConversation`); Undo and History › Continue → `agents.unarchive` (`continueConversation`). History → `agents.listArchived { artifactId }` ([artifacts](artifacts.md#history-earlier-conversations)). Open in Focus → `navigate('focus', { agentId })` |
| Design check | Screen → frame: `{ type: 'oide-check', id }` (a new id per click) and `{ type: 'oide-highlight', selector }` (`null` clears). Frame → screen: `oide-check-result` (`id`, page, at most 100 findings of rule, selector, tag, text and numbers, `truncated`, viewport). Counts only from the preview frame's own window, for the pending check's id, when it parses with `PreviewPickerMessage`; a late, foreign or malformed result is dropped |
| Compare › Visual scroll sync (design) | Screen → each frame on `oide-picker-ready`: `{ type: 'oide-scroll-sync', on: true }`, then `{ type: 'oide-scroll-to', x, y }` with the last offset either frame reported. Frame → screen: `oide-scroll` (`x`, `y`: the document's scroll offset in CSS pixels, 0 to 10,000,000; once per animation frame while sync is on, the same message the [draft preview](#data-flow) keeps across reloads), which the screen sends to the other frame as `oide-scroll-to`. The frame scrolls there instantly whatever the page's `scroll-behavior` (a smooth scroll would post its in-between offsets and pull the other frame back), and does not post back an offset it was scrolled to. Counts only from one of the two frames' own windows and when it parses with `PreviewPickerMessage`; used only to scroll the other frame |
| Point and comment (design) | Every HTML page main serves loads `/__oide/picker.js`. Screen → frame, `contentWindow.postMessage(msg, '*')` (the frame is an opaque origin): `{ type: 'oide-pick-mode', on }` and `{ type: 'oide-pins', pins: [{ n, selector }] }` (that page's pins, at most 100, selectors at most 500 characters). Frame → screen: `oide-picked` (selector, tag, text, page, rect, viewport), `oide-pick-cancel` (Esc), `oide-picker-ready` (each load; the screen sends mode and pins again), `oide-pin-clicked` (a marker's number: n, page; the screen opens that comment in the tray), `oide-pins-placed` (once the page settled: page and the numbers it could not place, at most 100; the tray flags those pins). A message counts only when `event.source` is the preview frame's own window and it parses with `PreviewPickerMessage` (`@oide/protocol`); its text only fills the note the user writes and chooses to send |
| Feedback message | `buildFeedbackMessage` (`model.ts`): "Feedback on the preview of <title> (v5):", a blank line, the ticked pins in marker order numbered 1..N ("1. index.html › \`main > h2\` ("Pricing that scales"): Make this heading smaller."; docs 'Under "Limits" › list item ("Five attempts"): Say three.'; a design pin made at a fixed Size adds its width after where it points: "1. index.html › \`main > h2\` (at 390px) ("Pricing…"): …"), the composer's text, then "Change the artifact to address each point." (one pin: "this point"). Plain text: comments and snippets are sent as written, quotes in snippets become apostrophes and backticks in selectors too. With an agent `agents.send({ kind: 'text' })` and the composer draft is cleared; without, `artifacts.startAgent` |

The Project select is the shared project scope (`useScope`): choosing a project here also scopes the
Wall, Files and Source control, and a scope chosen there filters this grid. Selection lives in the
route (`artifacts.artifactId`, via `replace`, so clicking cards adds no history); such a route only selects the card.
An open Viewer is in the route too (`open: true`, with `cardId` for a board opened on a card), for as long as it is
open, so Back and Forward (Alt+Left / Alt+Right) step through it:

- Opening a Viewer is a `navigate`: the grid's Open, a card's double-click, Compare, **Open artifact** (Wall, Focus
  suggestions, Review, the Command bar, a notification, the rail's needs-you mark), a design's **On cards** link, a
  board card's design. The router puts that artifact's grid before it (`historyStepsFor` in `stores/router.ts`), so
  Back from the Viewer shows the grid with its card selected and a second Back the screen before (Wall → Open
  artifact → Back → Back is the grid, then the Wall).
- Closing the Viewer (its Artifacts control, Keep as draft, Discard) is `closeArtifactViewer`: a step back to that
  grid, so Forward reopens it; a Viewer set with `replace` (a dev deep link) is replaced by its grid instead.
- Leaving an open artifact for another screen (its Agent panel opening Focus, Settings from the readiness panel) and
  pressing Back reopens it: same artifact, and the board on the same card. Back with unsaved edits shows it once with
  the edits (the draft resume below sees the route already opens it and adds no step); Back from a Viewer with edits
  leaves them as a draft (the card shows Unsaved), and a grid step reached again by Back or Forward stays the grid
  (the resume skips a screen arrived at with Forward steps left, so they are not dropped).
- An open artifact deleted since it was in history: the screen replaces the route with the grid, with no error and
  no `artifacts.get`.

### Where artifact agents live

An artifact agent (`AgentSummary.artifactId`, `workIn: 'artifact-folder'`: the Agent panel's agent, "Edit
<artifact>", a board's "Plan: …") belongs to its artifact, not the Wall ([ADR 0017](../../adr/0017-artifact-agents.md),
amendment 2026-12-07; [screen-wall](screen-wall.md)). The open view's Agent panel is where you see it, talk to it
and end it. Every way to it goes through `openArtifactAgent(artifactId)` (`screens/Artifacts/openArtifactAgent.ts`):
it shows the Agent panel (`useArtifactFeedback.setPanelOpen(true)`) and navigates to the artifact with `open: true`.

| Way in | What it does |
| --- | --- |
| Command bar (sessions and commands) | Finds the agent by title (`agentsInScope(…, { artifactAgents: true })`); Enter opens its artifact, not Focus |
| Desktop notification (needs permission, a question, finished, error) | Main's click handler (`showAgentFromNotification`) brings the window forward and sends `artifacts.openRequested { id, agentId }` to the window used last; the renderer opens the artifact (`connectArtifactOpenRequests`) |
| Rail › Artifacts | An amber count of artifact agents waiting for a permission or an answer, the Vault's too, also once the turn is over (`useArtifactAgentsWaiting`; accessible name "Artifacts: an artifact agent needs you"); a click then opens the first waiting agent's artifact, else the grid |
| Toast | Its needs-permission / question toast shows unless the person is on that artifact (`promptOnScreen` with `artifactId`), with **Open** (`connectNotifications`' `openFor`) |
| Grid card | The working / needs-you dot above |

Review never shows one (it does not submit for review): a review route with an artifact agent's id says the agent
is gone. Agents an artifact agent starts (`agents_start` from a board, Autopilot) are worktree agents on the Wall.

A conversation's tab in the Agent panel carries an amber "!" (`conversation-needs-you`; ", needs you" in its name and
tooltip) while it waits and another tab is selected. In the panel's width the prompt's buttons wrap (Allow once,
Always in <project>, Deny on their own lines), so a long project name never pushes Deny out of sight. The whole path
for a person on the Wall is tested: `test/integration/artifact-agent.test.ts` (the `notify` event, the desktop
notification whose click sends `artifacts.openRequested`, the badge and taskbar flash, the exact request id resuming
the turn) and `e2e/artifacts.spec.ts` (the toast's Open, the rail mark, the prompt in the panel, the tab mark, Allow
finishing the turn), both on fake-claude's `mcp-permission-call` (the real CLI's recorded prompt-tool call). No
recording shows Auto mode leaving an action to the person yet, so that case is not covered.

## Protocol additions (this screen)

`artifacts.uses({ ids })`, `artifacts.readVersion({ id, version })`, `dialog.pickFile`, optional
`projectId` / `location` on `artifacts.import`, `context` on the Spawn route params,
`artifacts.rename({ id, title })`, `artifacts.restore`, `baseVersion` on `artifacts.save`, and `change` / `version` /
`author` on the `artifacts.changed` event. ADR 0014 added `artifacts.importLink`, `refresh`,
`cancelRetrieval`, `files`, `readFile`, `writeFiles`, `importFiles`, `dialog.pickArtifactFiles`,
`retrieval` / `fileCount` on `ArtifactMeta` (version 0 allowed) and change `retrieval` on
`artifacts.changed`; the screen uses all of them and needed no further contract change.
`artifacts.importFiles` takes `uploads` (`ArtifactUploads`, `ARTIFACT_UPLOAD_LIMITS`): files of the device the browser runs
on, in web mode. `artifacts.import` and `dialog.pickFile` are no longer used by this screen. Designs on cards added
`artifacts.designCards` and `cardId` on the artifacts route. The Canvas added an optional `page` on
`artifacts.previewUrl`. Starting a design added `artifacts.figmaConnector` (`FigmaConnectorStatus`, ADR 0047
amendment). The artifact agent
added `artifacts.startAgent`, `agents.setModel` (and the `model-changed` event), `artifactId` and
`effort` on `AgentSummary`, `workIn: 'artifact-folder'` and `PreviewPickerMessage` (main side and
the picker script: [artifacts.md](artifacts.md)); the Select tool added `PreviewSelected`,
`PreviewMeasure`, `PreviewSelectStyle`, `PreviewTool` and the `oide-measure-end` / `oide-tool` messages
to it; moving artifact agents off the Wall added the
`artifacts.openRequested` event (main → the window used last). Telemetry ([telemetry.md](telemetry.md)):
retrieval and `artifact_agent_started` are observed in main; the renderer reports
`artifact_agent_message` (`lib/telemetry.ts` `trackArtifactAgentMessage`) for each message to an
artifact agent from this panel: `kind`, `feedback` (number of comments sent with it, 0 for a plain
message) and `has_text` (whether the user typed text), never the text or the comments. Preview › Check
reports `artifact_design_check` (`trackDesignCheck`): a count bucket per rule and whether the 100 cap
was hit, never selectors, text or the page.
Kept comment pins added `artifacts.pins`, `artifacts.setPins` and `ArtifactPin` / `ArtifactPins` /
`ARTIFACT_PIN_LIMITS` (`@oide/protocol`), stored by `ArtifactPinsRepo` (`@oide/store`); the Feedback
tray reports `artifact_pin_review` (`trackArtifactPinReview`: `kind` and `action` resolve or reopen, never the comment).
Design rules added `artifacts.designRules`, `artifacts.setDesignRules`, `artifacts.designRulesOptions`,
`designRules` on `ArtifactMeta` and change `settings` on `artifacts.changed`; `artifact_design_rules_set`
is observed in main. Write them from the project… added `artifacts.writeDesignRules` and
`DesignRulesOptions.projectTrusted`; it reports `artifact_design_rules_set` with source `generated`.
Export added `artifacts.export` (`ArtifactExportFormat`, `ARTIFACT_EXPORT_LIMITS`); `artifact_exported`
(the format only) is observed in main.

## Sketch

**Sketch** (pencil icon, `aria-label="Sketch"`, tooltip "Sketch: draw something and attach it as an image")
sits next to Attach file in the Agent panel composer, and in every other prompt input with Attach: Focus's
composer, the Wall question reply, Spawn's context row (dashed pill "Sketch") and Plan with an agent (pill
next to "Add image"). It is `SketchButton` in `components/Attachments.tsx`, with the same `AttachmentsState`;
it is off when Attach is, and at 10 attachments (the reason is its tooltip). The quickest way to say what a
screen should look like: boxes, arrows, a few labels, sent as an image like a pasted screenshot.

- **The canvas** (`components/SketchDialog.tsx`, a lazy chunk; Excalidraw itself stays in its own lazy chunk,
  shared with the whiteboard editor): a modal about 90% of the window (at least 640 x 480; on a phone the whole visible window) with the embedded
  Excalidraw as in the whiteboard editor (dark theme on the oIDE tokens from `excalidraw-theme.css`, bundled
  fonts through `excalidraw-env.ts`, `keepKeysInEditor` so app shortcuts do not fire; no AI, embeds, file
  open/save, image export, and the library trigger hidden). By touch a new sketch opens with the pen
  (`freedraw`), so a finger's first stroke draws; with a mouse, or on an existing sketch, it opens with the
  selection tool. On a phone by touch the buttons of Excalidraw's toolbar share the canvas's width
  (`excalidraw-theme.css`): at its own size it is wider than the canvas at 390px. Footer: **Attach sketch** (primary,
  Ctrl/Cmd+Enter; off with "Draw something first." while the canvas is empty) and **Cancel**.
- **Closing**: Esc (from the footer, or in the canvas when Excalidraw has nothing to cancel: no selection,
  picked tool, menu or text being edited; the pen a sketch opened with does not count as picked) and Cancel close at once when nothing is drawn; with a drawing they ask
  "Discard this sketch?" (**Keep drawing** / **Discard**). Editing, "Discard these changes?" asks only when
  the scene changed, and the attachment stays as it was. A press on the scrim never closes it.
- **Export** (`lib/sketch.ts`): Excalidraw's `exportToBlob` (PNG through a canvas, no WebAssembly) of every
  element, 24 px padding, on white whatever the canvas theme (dark lines on light read best for the model),
  at twice the scene size for small drawings and at most 2000 px on the long side; an export over
  `ATTACHMENT_LIMITS.imageBytes` is exported again smaller (`shrinkFactor`, a few tries, then an error in the
  footer). It becomes an `ImageAttachment` named `sketch.png` (then `sketch-2.png`, …) added through
  `AttachmentsState.putSketch`, so `withinLimits`, the tray and sending work as for any image.
- **Edit again**: the state keeps each sketch's Excalidraw scene (`sketches`, by item key) in memory only. In
  the tray a sketch's thumbnail and its **Edit sketch** button (pencil; Spawn's chip: the thumbnail) reopen the
  dialog on that scene; Attach sketch replaces the image in place (same key and name, still one attachment).
  Removing the attachment, or sending the message, forgets the scene. Nothing is written to disk or the store.
- `SketchButton` hosts the dialog, portaled to `<body>` but still inside the prompt input in the React tree.
  Its events end at `SKETCH_BOUNDARY` (clicks, presses, keys, focus, paste, drop, …): otherwise a click on
  the dialog would reach the host (a Wall tile opens Focus on a click and the drawing is lost) and a paste
  would attach to the message behind it. Only React's bubbling ends there (`isPropagationStopped`); the
  native event still reaches window and document, where Excalidraw and its popovers listen.
- Telemetry: `sketch_attached` (surface, element count bucket, `edited`) and `sketch_discarded` (surface);
  never the image or the scene ([telemetry](telemetry.md)).
- Tests: `components/SketchDialog.test.tsx` (Excalidraw stubbed), `lib/sketch.test.ts` (sizing helper), one
  "Sketch next to Attach" assertion in each surface's test, and the e2e in `e2e/artifacts.spec.ts` (draw a
  rectangle in a design's Agent panel; the tray's thumbnail is dark lines on white; no CSP violations or
  failed font loads). `e2e/phone-focus.spec.ts` draws with a finger without picking a tool, looks for the
  stroke in the attached picture, and checks that every toolbar button is whole on screen at 390 and 360px.
- Bundle: the Artifacts chunk grows 0.4 kB; `SketchDialog` is 10.5 kB; the shared `Attachments` chunk
  (16.8 kB) is now part of the first-load `index` chunk (+17 kB there, about the same in total).

## Excalidraw, CSP and bundle

- `@excalidraw/excalidraw` 0.18 (MIT; open question 16 chose it over tldraw), a devDependency of
  `@oide/desktop` like the other renderer libraries (bundled by Vite, not shipped as node_modules).
- **No CSP change.** Fonts are bundled: `apps/desktop/excalidraw-assets.ts` (a Vite plugin in both
  `electron.vite.config.ts` and `vite.web.config.ts`) copies `dist/prod/fonts/**` to
  `out/renderer/excalidraw-assets/fonts/` and serves them in dev; `excalidraw-env.ts` sets
  `window.EXCALIDRAW_ASSET_PATH` to that folder (absolute URL, since the packaged page's origin is
  "null") before Excalidraw loads, so they load under `font-src 'self'`. Excalidraw also names an
  esm.sh copy as a fallback `src` of every FontFace; Chromium reports a CSP violation for each of
  them (~240) when a board opens, so `excalidraw-env.ts` wraps `window.FontFace` to drop esm.sh
  sources. The e2e test checks there are no CSP violations and no failed font loads.
- Off on purpose instead of widening the CSP: file open/save and image export (the app saves through
  `artifacts.save`; SVG export subsets fonts with WebAssembly, which would need
  `'wasm-unsafe-eval'`), AI text-to-diagram (`aiEnabled={false}`), embeds (`validateEmbeddable`
  refuses all; `frame-src` only allows `oide-artifact:`). Element links open in the system browser
  (https only).
- Bundle (`electron-vite build`): first-load `index` chunk unchanged (+0.2 kB); Artifacts chunk
  53 → 75 kB; Monaco editor wrappers 8 kB (Monaco itself was already a lazy chunk); Excalidraw
  1.67 MB JS + 145 kB CSS, loaded when a board opens; fonts 13.1 MB (12.6 MB of it Xiaolai, the CJK
  hand-drawn fallback, fetched only for CJK text); about 9.8 MB of further lazy chunks
  (Mermaid-to-Excalidraw, font subsetting) that load only if those features are used.
  `out/renderer` grows from 11.6 MB to 36.3 MB on disk.

## Deviations from the design

- Search is in the header (see Layout); the design has no search.
- One **+ New artifact** button instead of the design's two ("Import from claude.ai" and
  "+ New artifact"): it opens on creating an artifact in oIDE, with importing from a claude.ai link
  or files as a secondary path inside the dialog (artifacts are now mostly made in oIDE). The design
  has no dialog for either; this one is drawn with the design-system fields, segmented control,
  ghost buttons and dashed drop zone.
- A link starts an agent that retrieves the files (ADR 0014) instead of a copy pasted by hand. The
  retrieving and failed states (card line, detail-pane block, open view) and the Update button are
  additions; so are the Files panel and "Open on this page".
- Failed: Delete is offered in the block only when there are no files (a failed first retrieval).
  After a failed update the artifact still has its content, so the block offers Retry and Open agent;
  Delete stays beside the title.
- The meta line says "from claude.ai" and "Retrieved 2h ago. Not synced: Update gets the latest
  version." instead of "synced from claude.ai": nothing syncs on its own.
- Open in claude.ai and Update are hidden for artifacts that did not come from claude.ai (and for
  claude.site links, which are not on the external-link allow-list). A design imported from a Figma
  frame (ADR 0047, not in the design) shows Open in Figma and Update instead.
- Grid thumbnails show the real content, not the stylised blocks drawn on the canvas (those are the
  placeholder until it loads, and for artifacts with nothing to show).
- The 190px doc preview fades its last line out (`.oide-md-fade`) instead of slicing it.
- The design has no agent in the open view, no point and comment and no Preview | Code switch: the
  Agent panel replaces the design's side-by-side editor and preview (the editor is now Code, in the
  same pane as Preview), and Edit / Preview / Compare became a segmented View switch on the content
  pane's toolbar instead of tabs in the header.

## Tests

Folders: `folders.test.ts`, `Artifacts.test.tsx` › "Folders" and `stores/router.test.ts` › "folders" (what
each covers: [Folders](#folders) › Tests). Drag and drop: `dragMove.test.ts`, `drop.test.ts`, `Artifacts.test.tsx` ›
"drag and drop" and `e2e/artifact-folders.spec.ts` (what each covers: [Drag and drop](#drag-and-drop) › Tests).
Right-click menus: `Artifacts.test.tsx` › "Folders" › "Right-click menus" and `Dialogs.test.tsx` ›
"MoveToFolderDialog" (what each covers: [Context menus](#context-menus) › Tests).

Move: `Dialogs.test.tsx` › "MoveArtifactDialog" (both directions' text and command, the project picker
before Move is enabled, a refusal inline with the dialog kept open) and `Artifacts.test.tsx` › "Move to
repository… / Move to Personal…" (the menu wording by location, the header following the move, the toast's
Commit, disabled with the reason while an agent works, not offered while a link is retrieved, a board
moved from its own More actions keeping its cards).

Export video: `ExportVideoDialog.test.tsx` (Make video off until a goal; the exact options with the defaults and
with a voice, pace and page; voice and pace remembered; closing stops a sample), `VoicePicker.test.tsx` (every
voice has a sample and a row; one sample at a time; arrow keys; Pace), `exportDesign.test.ts` (the item, the
started toast's Open, take and failure toasts) and `Editors.test.tsx` › "Export video… opens its dialog…", "Make
video with unsaved edits asks first…", "no Export video… for a whiteboard, a design with no files, or in web
mode"; `Board.test.tsx` › "a board offers no export". Checked 2026-12-12 in Chromium on the dev renderer: all ten
samples play with no CSP error and no request off the app's origin.
Export: `Editors.test.tsx` › "a design exports from More actions" (the six items in order with the size
hint, each sends `artifacts.export` with the Preview's size, 2× with `scale`, `fullPage` for the PDF, the
Exporting… toast at once, the done toast's Show in folder, the failure toast), "names unsaved edits before an
export, and Save and export saves first", "Discard deletes one variant folder; Comment opens Preview on its
page" (exports that variant, named in the item) and "a doc offers no export". Main: `test/integration/artifact-export.test.ts`. In Electron:
`e2e/artifact-export.spec.ts` exports a React design at Tablet size and checks the PNG is the Preview's
size with its colours, the full-page PNG and the PDF hold the whole page, and Save files leaves an
existing folder alone.

Canvas: `canvasModel.test.ts` (a frame per page and size, a row per page; at most 12; zoom to fit puts
every frame inside the viewport with the padding, never above 100%; only frames on screen or within the
margin are mounted; a pick in a frame at 50% zoom lands on the clicked element, `screenToFrame` /
`frameRectToScreen`; zoom around the pointer; stored layouts parsed field by field, Full height and the
page height too; Full height within bounds; only a height measured at the device height is kept (a
100vh page cannot run away); `judgeHeight` rechecks a disagreeing report, settles a confirmed one and
stops after 5; heights of another version forgotten; resize forgets the old height; duplicate right of its row;
a removed frame back in place; the wheel pans and zooms; zoom to frame). `artifact-picker.test.ts`: a
Canvas frame inspects only (no handles, drags, in-place text or edit keys) and passes Ctrl+wheel, the
zoom keys and its height on; it measures again on resize (with the new `vh`) and when asked; without the
flag nothing is passed on. `Canvas.test.tsx`
(three pages show six frames, each on its page's URL; a frame far off screen is paused, not mounted;
the layout survives unmount and a fresh store read from localStorage; double-click opens Preview on that
page and width; a comment picked in a frame at 50% places its form on the element and pins the page and
width; Undo on the removal toast; an empty canvas's Add all pages and Reset layout; the frame menu's
sizes, Custom width and Duplicate, and the right edge's arrow keys; Full height from the page's reported
height, a measurement made inside the tall frame settled after one recheck, a page that grows after its first
measurement (a React render, an image) measured again, at most 5 rechecks a load, a reopened React design kept at its height while it renders, a new width measured again (menu and edge),
a height of another version forgotten; Undo after Reset layout; each picker told `oide-canvas-frame` and the panel's note; Ctrl+= / -, a frame's `oide-wheel`,
Shift+2 and the arrows; the unsaved edits named with Save; with Select, Esc or a click on the empty canvas clears the selection and the next Esc turns Select
off). `main-services.test.ts`: `artifacts.previewUrl` with a `page` (a file of the version only).

Clearing and multiple selections: `artifact-picker.test.ts` (Esc with a selection posts `oide-deselected`
and keeps Select on, Esc again `oide-pick-cancel`; Esc clears a multiple selection at once, as do a
click on the empty page and `oide-select-clear`; with three selected an arrow nudges all three in one
`oide-canvas-edit` with `also`, or none on an auto margin; Ctrl+D / Del / Ctrl+G post `oide-layers-key`,
duplicates keep the selection on the copies and deletes drop it). `AgentPanel.test.tsx` (Esc outside
and inside the frame; three selected: Ctrl+D, Ctrl+G and Del act on all three as one step each, moving
several and grouping across frames toast why; the same from the Layers panel's keys and row menu on
three selected rows, and on a row outside them only that row; a nudge with `also` is one step, one
Ctrl+Z undoes it).
`layersModel.test.ts` › `planMulti`.

Select and Design panel: `artifact-preview.test.ts` runs the picker in a jsdom page (select mode posts
`oide-selected` with the box, box model and computed values of a styled element, and it parses; Enter /
Shift+Enter / Tab / Shift+Tab and `oide-select-nav` step through the tree; Alt-hover posts the
distances, Alt up ends them; Esc, V / C; nothing is posted while no tool is on, nor for a message from
another window). `AgentPanel.test.tsx` › "Select and Design panel": a selection from another window or
malformed is ignored, the panel shows W / H, font size and colour, measure distances, Shift+Enter and
the breadcrumb send `oide-select-nav` to the frame, Copy CSS / Copy as Tailwind write the expected
text, Comment and Select are exclusive and Esc leaves either, V / C and `oide-tool` switch tools.
`designInspect.test.ts`: hex colours, side shorthands, CSS and Tailwind of a flex container.

Direct edits: `design-edits.test.ts` (main: a font-size and colour merge into an existing `style`
without touching other declarations, a new `style`, removal, text of one element only, refusals,
allow-list and value limits in the IPC schema, a stale `baseVersion` gives `conflict`, Keep mine with
`over`, one version with the note that the next read sees). `artifact-picker.test.ts` › "direct edits"
(`oide-apply-style` by src and back to the page's own, text of a text-only element only, double-click
edit with Enter / Esc, `oide-history`). `designEdits.test.ts` (undo values, save vs ask, frame messages,
the request's wording). `AgentPanel.test.tsx` › "Direct edits (Design panel)": a field sends
`oide-apply-style` and marks the view dirty, Ctrl+Z reverts it in the frame and Shift+Ctrl+Z again,
Ctrl+S calls `artifacts.applyDesignEdits` with the pending edits, a refused edit is named and dropped,
auto layout only for flex containers, Ask the agent sends the expected text, read-only while Code is dirty.

Layers panel: `design-edits.test.ts` › "structure (Layers panel)" (each structural edit on an HTML
fixture gives the expected file with the rest byte-identical: duplicate, delete, move before / into,
wrap with re-indented lines, unwrap, rename and back; references followed through earlier edits;
CRLF kept; refusals for a stale source, the page's `body`, a move into itself, an unknown new element,
another file). `design-edits-jsx.test.ts` › "React designs: Layers (structure)" (each op on the
fixtures, the copy's `+newId` and the group's `<file>:<newId>` named by later edits, rename and its
removal, refusals as `expression` for a `.map`, a component's root and child and a list target, every
fixture element duplicated, deleted and ungrouped still compiling). `designEdits.test.ts` ›
`isRestructurable`, `sourceCounts`, `fileOfSrc` of React references, React edits not shown live but a
rename, `hasUnshownStructure`; `design-edits-jsx.test.ts` refuses a move into another
component or out of a `.map` callback. `artifact-picker.test.ts` › "Layers panel" (`oide-tree` with kinds,
names and sources; `oide-select-node` and `node` on `oide-selected`; hide and show; each
`oide-structure` op; the shortcuts and Alt+1); › "insert where dropped or clicked, hidden rows after a
reload" (`oide-drop-probe` before / after / into / end, the line drawn and cleared; placing posts the
click's place instead of selecting, Esc cancels; an insert `beforeSrc` lands right before its element
live, never before `body`; `oide-hide` by source before the tree is watched, by place only while the
tag and name still match).
`layersModel.test.ts` (tree shape, visible rows, move up / down, drop zones and refusals; the filter,
Shift+click ranges, branches; the hidden list; block names). `designEdits.test.ts` › "structure" (order kept, new ids, replay,
the request's wording). `AgentPanel.test.tsx` › "Layers panel (designs)": the tree renders from an
`oide-tree` message, selection syncs both ways, keyboard navigation and F2 rename saved as `rename`,
drag and drop sends the move and Ctrl+S saves it, a drop into itself is refused, Hide is not saved,
hidden rows are hidden again after a reload until Show all, the filter, a Shift+click range, Ctrl+click
and Alt+click on a chevron,
Ctrl+Z undoes a structural edit before Save (the frame reloads and replays the rest), Alt+1. E2E
(`artifacts.spec.ts`): dragging a section above another in Layers and pressing Ctrl+S reorders it in
`index.html`.

Insert and Assets: `design-edits-insert.test.ts` (a Frame into a selected container is its last child,
after an element, at the end of `body` or of a fragment; the new element's text in the same call;
HTML that is not a fixed template refused; before an element, refused before `body`; an image copied to `assets/` with a free name and referenced
relative to its page, none written when its insert is refused; a block of another page inserted as a
copy of its own source without its mark or `data-oide-src`; a block marked in the same save; Replace
image drops `srcset` and keeps `alt`; Make a block and back; JSX into a static parent, refused into a
`.map`; the schema's one place and one of `html` / `block`; `designAssets` lists blocks and images).
`artifact-picker.test.ts` › "Insert tools and Assets" (a template inserted last with its reference,
selected and in edit mode; no script; a block cloned without its mark; Replace image live, a
`javascript:` picture ignored; `block`, `alt`, `container` on `oide-selected`; F and T).
`AgentPanel.test.tsx` › "Insert tools and Assets (designs)": T with nothing selected places a text with
a click (before the element clicked) in edit mode (Select on) and Save writes the insert and its text;
Esc while placing places nothing; a block dragged from Assets lands where the frame says (the label
names the place); Make a block's toast and Show, a taken name refused; a block's menu renames it,
stops it being a block (on another page) and selects the original; image thumbnails; Frame into a container, Divider after a leaf; Replace image
shows the file and saves `image` with the asset under a free name, alt kept; Make a block lists it in
Assets and Enter inserts a copy; another page's block and an image from Assets. E2E
(`artifacts.spec.ts`): a block of `about.html` inserted from Assets and a Text typed in place, saved,
are in `index.html` and in the reloaded preview.

Move and resize on the canvas: `artifact-picker.test.ts` › "canvas handles, guides, reorder and
multiple selection" (a corner handle dragged 40 px posts a width of +40, Shift keeps the ratio, the
click that ends a drag selects nothing; a padding drag posts its side, Alt all four; a reorder drag in a
flex row shows a ghost and an insertion line and posts the move before the right sibling, or into the
parent, and nothing when dropped in place; a positioned element snaps to a sibling edge 3 px away with
a guide and not 6 px away; a gap handle posts `gap`; arrow nudges; a press on the selection keeps
its `pointerdown` uncancelled; a badge held by `right` moves through `right`; an auto margin is
refused; Shift+click posts
`oide-multi-selected`; handles and guides are only picker layers, never in the tree, the markup or an
edit). `arrangeModel.test.ts` (flex align and distribute, reversed directions, wrap, positioned
elements, the reasons). `AgentPanel.test.tsx` › "Move and resize on the canvas (designs)": a resize is
a pending edit, Ctrl+Z reverts it, Ctrl+S saves it with a gap edit; Fixed drops `flex: 1`; a gesture
while the edits wait on a conflict is put back; a reorder is a saved `move`; Align left on two flex
children sets the container's `align-items`; Distribute on absolute children sets their `left`; a mixed
selection disables both with the reason; and › "Layers panel" Shift+click. E2E (`artifacts.spec.ts`):
resizing a card by its corner and dragging the gap of a flex row in the preview, then Ctrl+S, writes
`width` and `gap` into `index.html`; dragging a button between two others in a flex row (ghost and
insertion line) and an absolute badge held by `right`, then Ctrl+S, writes the move and `right`.

Styles and variables: `model.test.ts` › "styles and variables": colour keys (hex, rgb, hsl, alpha), the
`:root` variables and their uses, colours with counts across HTML / CSS / JSX (ids, anchors, comments,
page text and variable values not counted), text style combinations, spacing and radii; edits written
to every declaration; Make a variable replaces exactly the counted uses and declares it once (or per
page without a stylesheet); the agent for Tailwind React designs; design rules colours, unused and
differing; the variable and text style that match a selection. `artifact-preview.test.ts`:
`oide-set-vars` sets and removes custom properties only. `AgentPanel.test.tsx` › "Styles": an edit
goes live to the frame (again when another page loads), Save writes one version (`writeFiles` on the
declaring file, `edit_var`) and the preview reloads with the new value; Discard; Make a variable's
preview and write (`make_var`); design rules colours and the flag; Fill and Text show `var(--accent)`;
a Tailwind React design asks the agent.

Variations: `Editors.test.tsx` › "Variations" (the view only for a design with `variants/` files, a card per
variant with its README's one-liner; Use this one sends `artifacts.writeFiles` with the variant's page over
`index.html` (links rebased), its files deleted, the note and `baseVersion`, then Discard the others deletes
the rest and the view returns to Preview with the variant's text in Code; Discard one; Comment opens Preview on
the variant's page, the toolbar saying Variant <name> with Show index.html; pins on a used variant's page move to the entry and Discard the others removes theirs, after asking; Keep leaves a commented variant, an uncommented one goes at once; Undo on the Use and Discard toasts restores the version before and puts the pins back; the Current card, Open with no tool on and Back to variations, Compare with current's two frames; Use waits on unsaved edits). `e2e/artifacts.spec.ts` › Variations runs it in the built app (three frames served by main, Use this one, Preview on the chosen page). `AgentPanel.test.tsx` › "Explore
variations…" (fills the first-message composer with the template, `<what to explore>` selected, reports
`artifact_variants` requested, sends only when the person does; after the text typed in a running agent's
composer; designs only). `model.test.ts` covers `variantsOf`, `promotePlan`, `rebaseRefs`, `variationsPrompt`.

`AgentPanel.test.tsx`: the View switch opens on Preview and moves to Code and back with the arrow
keys and Home (and is remembered), hide / show the panel; the Size switch (Mobile sets the frame to
390px and reports `artifact_preview_size`, a narrow pane scales it and says so, the choice survives
Code and back, the arrow keys move it, a pick in a scaled frame places the form on the element and
the pin records 390; Custom 1440 then 375×667 and Landscape lay the page out at 667, an invalid
size is marked and not used, the choice is in localStorage and a fresh store reads it back; the
shortcuts 0-4 and Shift+R, not while typing; a 1000px Canvas frame opens in Preview at Custom 1000, a
Mobile one at Mobile; no Size for docs). `Editors.test.tsx` › Compare: Visual: the Size switch in
Compare's toolbar resizes both frames (and Landscape) without leaving Compare, none in Code; Overlay
is remembered across Code and back and in localStorage. `model.test.ts`: `parsePreviewDims`,
`previewSizeWidth` (landscape), `sizingForWidth`, `parsePreviewSizing`. History on a design: a conversation's Compare opens Visual
on that conversation's versions (`__oide/v/3/…`, `__oide/v/4/…`), reports `artifact_compare_opened`
(`visual`, then `code` on the switch), and another row's Compare opens Visual again; starting the agent (intro, mode and model
picked, `artifacts.startAgent` with text, mode and model, the panel switching to the agent,
`artifact_agent_message` with `feedback: 0`), `needs_project` answered with "Run the agent under";
with an agent: the transcript region and its `agents.events` page, Compact through the dialog,
model and effort through `agents.setModel`, mode through `agents.setMode`, Bypass only when Settings
allow it, no model picker for a custom model, Stop; several conversations: the switcher's tabs with
status (newest selected), switching shows each one's transcript, mode and composer and a message goes to
the selected one only, Ctrl+Alt+← / → and ← / → on a tab, the needs-you mark on a tab not selected and a
notification (`artifacts.openRequested`) selecting it with its prompt, New conversation alongside (selected,
then off at the cap with the reason; the draft tab has no ×), End conversation by a tab's × or a middle
click (no `Conversation menu` button; the × does not select the tab first; no "Archived" or "Wall"; Undo
brings it back as a live tab; asks to stop one that works; a right click ends nothing; the last one ended
leaves the first-message composer), History with
live ones on top (opening one selects its tab), Continue alongside (nothing ends) and off at the cap; point
and comment: a pick from the frame's own
window opens the form while picks from another source or malformed messages are ignored, two pins
with one unticked send a text with only the ticked one (exact text), the frame gets the pick mode
and the markers and gets them again on `oide-picker-ready`, the sent pin stays as Sent · v3 (collapsed,
stored with its version and agent) and the unsent one stays; kept pins: stored pins show when the
artifact opens and still show after a restart (store reset, new mount), a later version by the agent the
pins went to offers Addressed in v4? with Resolve (Show 1 resolved) and Reopen (sent again with the next
Send), another author's version leaves them Sent (`artifact-pins.test.ts` in `@oide/store`: limits,
unparseable rows ignored, deleting the artifact deletes its key; e2e `artifact-pins.spec.ts`: a pin made in the
built app is in the tray again after quitting and starting on the same profile); comments start an
agent when there is none (with the typed text), Esc in the frame turns Comment off, a doc block
picked by click with its heading, marked and removed, Comment disabled with a reason on the
`srcdoc` fallback; design checks: results from another window, malformed ones and answers to
another check id are ignored, the list words each finding, a row outlines its element, Add to
feedback and Add all make pins whose sent text names the selector and the rule, a clean page says
so (and `artifact-preview.test.ts` runs the picker in a jsdom page: each rule found once, a clean
page none, the cap at 100). `model.test.ts` also covers `artifactAgentOf` (newest first, the selection kept while
live, falling back to the newest; New conversation at the cap), `conversationTabs`, `adjacentConversation`,
`conversationToEnd`, `isAgentWorking`, `pinWhere`,
`buildFeedbackMessage` (order, ticked only, quotes, typed text, text-only, "(at 390px)" for a pin made at Mobile and nothing at Fit), `frameFit` (centred, scaled down, never wider than the pane) and `nextPinNumber`;
`lib/mock/library.test.ts` the mock artifact agent (writes a version, two more alongside, `busy` at
the cap, a new one after archiving, `needs_project`). `Editors.test.tsx` runs with Code remembered and switches to Preview to
check the live doc render. `Editors.test.tsx` "Unsaved edits survive leaving the screen": draft and badge back after a remount,
reopening from the rail (no artifact in the route), Keep as draft (grid kept, badge, no auto-reopen,
the card reopens it), no Keep as draft without edits, a failed `artifacts.list` keeps the drafts
and resumes on the next good load, drafts of deleted artifacts are pruned, a changed entry file
drops the draft with a notice (on resume and on reopening from the card), a route change while a Viewer
is open never sets `lastOpenId` to an unseen artifact, Save / Discard / Use theirs clear it, an agent write while away opens
the conflict banner, whiteboard drafts. `Artifacts.test.tsx` "draft store subscription": no
re-render per keystroke; "Artifact agents live in their artifact": the working / needs-you dots (none for an
idle or archived agent, or a worktree agent) and `artifacts.openRequested` opening the artifact with the
panel showing. `components/frame/Rail.test.tsx`: the rail's needs-you count and its click;
`CommandBar.test.tsx`: an artifact agent found by title opens its artifact; `stores/ui.test.tsx`: Open on
its toasts and `promptOnScreen` for it; main `agents-notify.test.ts`: the notification click route. `Dialogs.test.tsx`: New artifact closes on a scrim press only while untouched (a typed title, a changed
project, a typed link or a dropped file keep it open, and so do an image or a sketch attached in Start
from; Esc, × and Cancel still close). Its "Start from" cases: Start from (Describe it, Add image, Sketch)
shows only for Design; Create with an added image, or with a sketch drawn in the dialog (Excalidraw
stubbed), calls `artifacts.create` (`from: 'reference'` / `'sketch'`) then `artifacts.startAgent` with the
attachment and the brief, and hands the agent to the screen; Create without them starts no agent; Start
from with "No project" asks for one; an agent that cannot start still gives the design; Create waits
("Attaching…") for an image still being read; a picked file that is not an image is refused; dropped images
attach while a drop with an HTML file opens the Files import. `Artifacts.test.tsx`
"Whiteboard › Turn into a design…": a design in the same project and location, its agent started with the
PNG and the whiteboard id in the text, opened with the Agent panel; off while the whiteboard has unsaved edits.
`model.test.ts` (filters, use lines, reads/writes grouping, version labels, claude.ai host check,
`openLinkOf` / `canOpenFigmaLink` and `importLinkError` with Figma links, `kindFromFiles`, `entryCandidates`, `baseName`, `activeRetrieval` /
`retrievalLine` / `canUpdateFromLink`, Monaco language per entry and per file, `fileTree`, image data
URLs and pages, front matter, whiteboard validation, `liveDecision`, author labels, diff text, rename
titles), `Artifacts.test.tsx` (kind / scope / search filtering, one creation button, Give to an agent
route with the context chip, Plan the build… opening the board's Plan dialog with the design chip, the
goal and a board select of the design's project only, then the board with the planner; disabled with the
reason when the project has no board, New board creating one and opening the dialog; not on docs, Open in claude.ai only for claude.ai imports, Open in Figma and Update from
Figma for a Figma import, DOMPurify strips scripts;
**New artifact**: opens on create with Title focused, import behind the secondary buttons, the
"Import from" radio group with arrow keys, and back to create with focus following; A link: live check with the chat-link
reason and `aria-invalid`, each disabled reason as `aria-describedby`, no paste box or steps,
`importLink` with the project (and title, kind, location when chosen), no projects; Files: picked
files listed and removable, "Opens on", "Came from" check, `importFiles` with `entry` and `url`, a
folder by `folderPath`, several dropped files with the folder refusal, dropped images added with
`writeFiles` and `baseVersion`, images alone refused, the dev build's drop message; Create: title
required, kind, repo default; scope reset and reopening on create; files dropped on the grid open the Files import;
**retrieval**: retrieving and failed card lines with icon and text, the retrieving block with the
agent's status, activity and queued line, Cancel, Open agent, the failed block with its reason,
Retry and Delete (no-files copy), Update with "Retrieved 2h ago", `needs_project` answered with the
inline select, `busy`, the current version kept on show during an update, reload on change
`retrieval`, the open view at version 0; **broken imports**: badge, Retrieve with an agent,
Choose files… imports then deletes (and keeps it when it changed), an old chat link neither retrieved
nor carried over, focus in the open view; React design: saved version by URL, a past version from History
by its versioned URL and Back to latest, a notice when main serves no URL for it, never `srcdoc`), `Editors.test.tsx` (Monaco, Excalidraw and the diff editor stubbed: doc
edit with live preview saved as v2 with `baseVersion`, agent write loaded with "Updated by",
conflict banner with Compare / Keep mine / Use theirs, a `conflict` save error, whiteboard dirty
tracking and reload, rename, delete with confirm, compare from History; **Compare › Visual**: a
design's Compare opens on Visual with two frames on the From and To versions' URLs
(`__oide/v/1/…`, `__oide/v/2/…`) and their labels, the selects swap them, Code shows the diff; Overlay's
divider moves 5% per ← / → (and the From frame's clip with it) without reloading the frames; scroll
from one frame reaches the other, a loading frame joins at the last offset, malformed or foreign
messages move nothing; "Your unsaved changes" only in Code; the conflict banner's Compare opens on
Code; docs and whiteboards keep the diff with no Visual switch and no frames; **several files**: the tree
with "Opens on", another file saved with `writeFiles` and `baseVersion`, the discard confirm, entry
saves through `writeFiles`, another file's agent write taken quietly vs a conflict with Keep mine,
reload and Use theirs, an image as a data URL, Open on this page; a first retrieval landing while
open; **live preview of unsaved design edits**: typing in Code sends `artifacts.previewDraft` once
after the debounce and nothing for an edit undone before it, Preview loads the draft URL with "Previewing
your unsaved changes." and Comment off (Select on), Save and Discard send the clear, the Files panel
editor's file previews beside it and is dropped when its edits are discarded), `Preview.test.tsx` (`DesignFrame` on a draft: the draft URL asked for once, a reload per
new draft that posts `oide-scroll-to` with the last `oide-scroll` once the new page's picker is ready,
nothing for a page opened by a link, a page at the top or another window's messages, back to the saved
URL when the draft is gone), `lib/mock/library.test.ts` (the dev mock's retrieval: an /artifact/ link fails with the
reason, a claude.ai/design link becomes nine files, `busy`, `needs_project`, cancel, files read and
written, `conflict`), `excalidraw-env.test.ts` (asset path, CDN sources dropped). E2E
`apps/desktop/e2e/artifacts.spec.ts`: the dialog opens on create, a chat link is refused in the
claude.ai link import, then back on create it makes a doc that is edited in Monaco and saved as v2; draw on a whiteboard in the
packaged-CSP build and save v2 with bundled fonts and no CSP violations; Compare › Visual on a React
design with two versions renders both (`__oide/v/1/…`, `__oide/v/2/…`), scrolling one frame scrolls the
other and both stay put on pages with `scroll-behavior: smooth`, Overlay's divider moves with ←, and Code shows the diff (screenshots `artifact-compare-visual-side.png`,
`artifact-compare-visual-overlay.png`). E2E `apps/desktop/e2e/board-header.spec.ts`
(1280×800, Agent panel open): a board's header is two rows, every row-1 control on the row's vertical
centre (±2px), the strip right under it; Autopilot's line and an open card panel change neither row 1
nor the header's height; `/` focuses Search cards; a doc's header has the same row height with Back and
the title in the same place. `Board.test.tsx` › The board header: what sits in row 1 and in the strip,
the gear's name and tooltip, no strip for a board with no project, `/` and the narrow search button.

## Gaps

- Layers on React: an element inserted with the Insert tools has no reference until Save (later
  Layers actions on it are requests), and an element made once from a source the tree does not show
  whole (over 2000 elements) is a request. Group takes one layer (no multi-select in the tree yet). Undo of a structural edit reloads the page (scroll is kept, state
  inside the page starts over).
- Insert: Blocks come from
  HTML pages only; a block's URLs in `<style>` elements or stylesheets are not rebased (its own
  attributes and inline `url()` are), and the live copy of another page's block is written for a page
  at the design's root (the saved copy is right for its page). An inserted element's own
  children have no source until Save (editing them before Save is a request). A block made in the
  pending edits has no thumbnail until it is saved. In a React design only templates go in, and only
  into an element with static children; the new element is editable after Save.

- Whiteboards have no source (JSON) view; agents write the JSON directly and Compare shows it.
- An agent write to a whiteboard you have not edited remounts Excalidraw, which resets zoom and scroll.
- Excalidraw image export and "copy as SVG" are off or degraded (see Excalidraw, CSP and bundle);
  "copy as PNG" from its context menu still works.
- The Xiaolai CJK font is 12.6 MB of the bundle; drop it from `excalidraw-assets.ts` if size matters
  more than hand-drawn CJK text (CJK then falls back to a system font).
- The app keymap treats Monaco's EditContext element as non-editable (`lib/keymap.ts`
  `isEditableTarget`); the Artifacts editors stop plain keys themselves, other Monaco hosts (Files)
  may still see J / K / N shortcuts fire while typing.
- Dropping files works only in the desktop app (the preload bridge reads the paths); the dev mock
  has no `attachDropped`, so use Choose files there. A drop takes at most 50 files and no folders.
  Dropped images have no path, so they arrive as a second version ("Added the dropped images"), and
  images alone can't start an artifact by drop (Choose files… can).
- React designs preview the current version and its unsaved edits; past versions render from
  History (ADR 0048), in the detail pane's small frame and full size in the open view's History.
- Compare › Visual's Difference blends the two frames as rendered (CSS `mix-blend-mode`), not a
  pixel diff: anti-aliasing and sub-pixel shifts light up too, and holding H flips in place but
  does not mark the changes.
- The live preview of unsaved edits reloads the whole page on each pause in typing: state inside the
  page (a React component's state, an open menu, a page reached by a link, variables set live in the
  Styles tab) starts over, and only the page's own scroll comes back (not a scrolling box inside it).
  It covers files that exist in the current version (not a new file), and only the entry's Preview and
  the preview beside a file in the Files panel: Canvas frames, another page opened from the Canvas, the
  grid card, the comment pane and review captures show the saved version. Several Viewers of one
  artifact (two windows) share main's one draft per file.
- Several files: Compare works on the entry file only (`readVersion`); History › view shows every file of
  the version (ADR 0048); Restore
  brings back every file (`artifacts.restore`). The Files
  panel edits one non-entry file at a time, has no rename, add or delete, and no Compare for
  non-entry files. The design preview beside a non-entry file shows that file's unsaved edits live
  (a CSS edit shows as you type) along with the entry's.
- With today's CLI most claude.ai `/artifact/` links fail retrieval with a reason (no CLI tool reads
  them yet); the failed block says why and offers Retry, Open agent and Delete. Claude Docs and
  claude.ai/design links work when the CLI has those connectors. A Figma frame works only when the
  user connected Figma in Claude Code; otherwise the agent's reason ("Connect the Figma connector in
  Claude Code, then Retry.") shows with Retry.
- A replacement made from a broken import's files gets a new id, so agents that knew the old id
  must be pointed at the new one.
- Agent panel: not offered at version 0 or on a broken import (the retrieval block and the fix
  panel own that space), so an agent cannot create the first files of an empty artifact from here.
  Its rows are Focus's, at Focus's sizes; subagent cards open Focus. A model change applies from the
  next message, not to a turn already running. The transcript store is Focus's single-agent store,
  so the panel and Focus never show two agents at once (they are never on screen together).
- Point and comment: picking in a doc is by pointer only (no keyboard way to pick a block; typing in
  the composer is the alternative). Doc markers follow the block's index, so an edit that adds or
  removes blocks above a pin moves its marker. Design pins point at the saved version's elements
  by selector; after the agent changes the page a selector may match another element or none. Pins
  are kept on this machine only (oIDE's database, not the artifact folder), so a teammate's copy of a
  repo artifact has none. Resolve is the user's call: oIDE does not check that the agent's version
  addressed the point, it only offers Resolve once that agent has saved a newer one. Whiteboards
  have no point and comment.
- Design checks are heuristics from computed styles, not a full audit: contrast skips text over
  images and gradients and ignores text shadows; accessible names follow a short version of the
  accname rules; the 24×24 px rule does not measure spacing between targets; overflow looks only at
  the right edge. They run on the page the frame shows (the unsaved edits when it shows them), at its
  current width.

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `artifacts.give-to-agent`, `artifacts.history` (2+ versions: view, compare, restore) and, on boards, `board.start-agent` (open a card, Start an agent), `board.queue-approves`, `board.not-approved`, `board.changed-since-approved`, `board.blocked` and `board.roles` (approvals, Blocked by and column roles, [kanban-boards](kanban-boards.md#approval-by-a-person)).
