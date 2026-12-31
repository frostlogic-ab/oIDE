# Artifacts

A local library of designs, docs and whiteboards that you and your agents read and write. An
artifact is a folder of files: one **entry** file that opens first, plus any pages, styles and
images it needs.

| Kind | Entry file | Preview | Open (edit) |
| --- | --- | --- | --- |
| Design | An HTML page, an SVG or a React component; a design can have many pages, styles and images | A sandboxed frame with no network access | Monaco beside the sandboxed preview of the saved version |
| Doc | A Markdown (or other text) file | Rendered and sanitized | Monaco (Markdown) beside the live preview |
| Whiteboard | An Excalidraw file | A read-only drawing | The embedded Excalidraw whiteboard editor |

Ctrl/Cmd+S saves in every editor; each save is a new version. If an agent saves a new version while
you are editing, oIDE keeps your edits and lets you compare, **Keep mine** (saved on top as a newer
version) or **Use theirs**.

## Where they live

When you create an artifact you choose **In the project's repo** (`.oide/artifacts/`, shared through
git) or **Personal** (oIDE's app data). Every save is a new numbered version.

You can change your mind later from the open artifact's **More actions** (the **⋯** button):

- **Move to repository…** puts a Personal artifact in `.oide/artifacts/<name>/` of its project (pick the
  project first if it has none). It is shared with your team once you commit it: the toast after the
  move has a **Commit** button that commits that folder and nothing else.
- **Move to Personal…** takes a repo artifact out of `.oide/artifacts/`. The folder's removal shows in
  Source Control until you commit it (copies already committed stay in git history); from then on it is
  kept in oIDE on this computer only.

Either way the artifact keeps its id, every version in History, and every board card that links it, and
a kanban board keeps its cards. The item is greyed out while an agent is working on the artifact or its
link is being retrieved; hover it to see why.

## The screen

- Kind tabs (All, Designs, Docs, Research, Whiteboards, Boards), the project scope, search, **Research…** and **New artifact**.
- Each card says how agents use it: "Being written by an agent", "Read by 2 agents", "Not used by
  agents". While a link is being retrieved it says "Retrieving with an agent"; after a failure,
  "Retrieval failed" (or "Update failed" when the artifact already has files).
- The detail pane shows a live preview, **Open**, **Give to an agent** (opens Spawn with the artifact
  as context), **Update** (for an artifact that came from a claude.ai or Figma link), **Open in
  claude.ai** or **Open in Figma**,
  **Agents using it** (reads or writes), **History**, and Rename / Delete.
- An artifact tagged with an extension's artifact type opens in that extension's viewer when the
  extension is on (see [extension contributions](/extensions/contributions#other-contribution-points)).

## New artifact

One dialog, three ways to start. Pick under **Start from**; oIDE remembers your last choice. The main
button stays disabled until the choice can go, and says why next to it. Dropping files on the
Artifacts grid opens the dialog on **Files** with them chosen.

- **A claude.ai or Figma link**: paste a claude.ai link (Claude Design, a published or shared
  artifact, or a claude.site artifact) or a link to a Figma frame. Optionally give a title and a
  kind; otherwise oIDE uses the artifact's own (a Figma frame is always a design). Choose the
  **project** the agent runs in (required), then **Retrieve**. Links to a chat are refused with a
  reason: open the artifact in the chat and copy its own link. A link to a whole Figma file is
  refused too: copy a link to a frame (right-click it › Copy link).
- **Files**: **Choose files…** (any type), **Choose a folder…** (its files, with their folders), or
  drop them on the dialog. For a design with several pages, **Opens on** picks the entry. You can add
  a **Came from** link, so **Open in claude.ai** (or **Open in Figma**) appears on the copy. Dropped images alone can't
  start an artifact (a drop doesn't give oIDE an image's path); use Choose files… for those.
- **Blank**: a title and a kind (design, doc or whiteboard).

At the bottom, **Where it lives** is the project's repo or Personal. A link or files default to
Personal; a blank artifact in a project defaults to the repo.

## A link: an agent retrieves it

There is no public API for claude.ai artifacts, and oIDE never downloads one or uses your claude.ai
sign-in. When you choose **A link**, oIDE creates the artifact empty ("No files yet") and starts an
ordinary agent in the project you picked. That agent opens the link with **your own Claude Code
CLI**, copies the files it finds (pages, styles, images, with their folders) and hands them back to
oIDE. The artifact fills in when it is done, as its first version.

- **Follow it on the Wall.** The agent is titled "Retrieve" followed by the artifact title, takes a slot like any
  agent (it queues behind **Max running**), and asks for permissions like any agent. The artifact's
  detail pane also shows its live status, with **Open agent** to jump to it and **Cancel**.
- **It can fail, and says why.** The card turns red with "Retrieval failed" and the agent's reason.
  The most common one today: the Claude Code CLI has no tool that can read that kind of link (it can
  read Claude Docs and claude.ai/design projects, but not an artifact from a chat). The reason then
  suggests what to do: download the files on claude.ai and use **New artifact › Files**, or ask
  Claude on claude.ai to save it as a Doc. When a CLI update adds such a tool, retrying works without
  any change in oIDE.
- **After a failure** you can **Retry** (a new agent tries again), **Open agent** (read what it
  said), or **Delete** the empty artifact. Nothing is created from a link that failed.

## A Figma frame: an agent recreates it

oIDE never calls Figma or holds a Figma token. When the link is a Figma frame, the agent reads the
frame with the **Figma connector you set up in Claude Code** (Figma's MCP server: the frame's
structure, its variables and a screenshot) and writes it as a design: an HTML page (or a React
component when the title asks for React) with its images, plus `reference.png` (the frame's
screenshot, to compare with) and `tokens.md` (its variables). It is a faithful rendition, not
Figma's own export.

- **Set up the connector first.** Add Figma's MCP server to Claude Code (see Figma's guide to its
  MCP server) and sign in to Figma there, in Claude Code. Without it the retrieval fails with
  "Connect the Figma connector in Claude Code, then Retry."
- **The agent downloads only Figma's own image links.** To save the images and the screenshot as
  files, it may download the image URLs the Figma tools hand it (for example
  `http://localhost:3845/assets/…` from the Figma desktop app), and nothing else; like any command,
  that can ask for your permission. When Figma only shows it the screenshot, it copies the file
  Claude Code saved that image to. If there is no file at all, the design is still made without
  `reference.png`, and its History entry says so.
- **A Figma link is always a design.** Importing files or code with a Figma link as **Came from**
  works only as a design.
- **Open in Figma** opens the frame in your browser; **Update** has an agent recreate it again as
  the next version.

## Update

An artifact that came from a link keeps it. **Update** (the refresh button in the detail pane, "Update
from claude.ai" or "Update from Figma") starts a new retrieval agent for the same link. The current version stays in place
and keeps working while it runs ("You're seeing v3 until it's done"); the result becomes the next
version, so nothing is lost and you can **Compare** or **Restore** the older one. If the artifact
has no project, oIDE asks which project the agent should run in. The detail pane shows when it was
last retrieved, and reminds you that it is a copy, not synced: nothing updates on its own.

## Several files

A design retrieved from Claude Design, or created from files or a folder, is a multi-file artifact.
Its header says "9 files". Open it and the **Files** panel appears on the left: a tree of folders and
files with the entry marked **Opens on**.

- A text file (HTML, CSS, JS, JSON, Markdown…) opens in the editor, with the design's preview beside
  it. Saving a file writes a new version in which the other files stay exactly as they were.
- An image shows inline; other binary files say they can't be shown.
- For another HTML page, **Open on this page** makes it the entry (a new version, no file changes).
- If you have unsaved edits, switching files asks before it discards them. If an agent changes the
  file you are editing, you get the same banner as for the entry: **Keep mine** or **Use theirs**.

The Files panel edits one existing text file at a time. To add, remove or rename files, ask an agent
or re-import.

Designs are HTML pages or React components. React runs in the same sandboxed preview as HTML,
offline and without network access, using a runtime that ships with oIDE. Older versions of the
preview or unsaved React edits show a short notice instead: save to preview the change, and use
**Compare** for older versions.

## History and restore

**History** lists every version, newest first, with who made it (you, or an agent) and a note.
Every version is a complete snapshot of all the files. Click an older version to preview it
("Viewing v2 (current is v4)"), then:

- **Restore** brings back that whole version, every file and the entry it had, as a **new** version
  ("Restored v2 as v5"). Files you added or changed since then go back to how they were, and files
  you deleted come back. Nothing is lost: the version you restored from, and the one you left, stay
  in History. If someone saved in the meantime, Restore stops and tells you instead of overwriting it.
- **Compare versions** shows a diff between any two versions, or your unsaved changes. Compare and
  the version preview show the entry file.
- **Back to latest** leaves the old version.

Each artifact keeps its newest 50 versions (boards 200); older ones are deleted when it is next saved.
Change the number, or keep every version, in Settings › Artifacts & claude.ai › Versions kept per artifact.
Once older versions are gone, History ends with "Older versions are not kept", linking to that setting, and
Compare lists only the versions still kept. If a version you were comparing is deleted by a later save,
Compare says it is no longer kept instead of showing an error, and "Changes since" in Plan the build lists
the changes from the oldest version still kept.

## GitHub issues on a board

A board can bring in GitHub issues as cards, through the GitHub CLI (`gh`) you are already signed in to.
Open the board, then **Columns and properties › Sources**, and add a **GitHub Issues** source with a label
(`oide` is suggested). Only issues that carry the label come in: on a public repository anyone can open an issue,
but only people with triage rights can label one.

- oIDE reads the issues after each background fetch, and when you click **Sync now** in the board's header (at
  most every 2 minutes). The header says how many issues the board has and when it last synced, or why it can't:
  gh is missing or signed out, you are offline, or the project is not trusted.
- Each open issue becomes one card in **Proposed** (or the column you picked), never in the queue, so you read it
  before an agent works on it. The card's **Issue** property links to the issue.
- When an issue changes on GitHub, its card gets a comment, and the card stays as it was until you click
  **Refresh from issue** in the card. A closed issue gets a comment, and the card does not move.
- When an agent started from such a card opens a pull request, the description ends with `Closes #12`, so
  merging it closes the issue.
- oIDE never writes to GitHub on its own: no labels, comments or closing.

## Plan with an agent

**Plan with an agent…** in a board's header (also in the board's Agent panel before a conversation starts,
and a design's **Plan the build…**) asks an agent to read the project and add cards for a goal you give.
Add files, artifacts or screenshots as context. The **Model** row picks the Claude Code model and effort
the planning agent runs on: it starts on your project's default, so leave it for the usual run, or pick a
stronger model for a large feature or a cheaper one for a small change. The choice is for this run only;
the project's defaults stay as they are. The planning conversation in the Agent panel shows the model it
runs on. The new cards land in the board's first column that is not the queue or done, and nothing starts until you move them to the queue.

## Research with an agent

**Research…** (in the Artifacts header, beside **Plan with an agent…** in a board's header, and
**Research with an agent…** in the Command bar) asks an agent to study a question before anything is
planned. Use it instead of Plan with an agent… when you want a feature but do not have the full picture
yet: which library fits, how others solved it, what it would touch in the project, what could go wrong.
Plan with an agent… turns a goal you already understand into cards; a research gives you a report to
decide from, and puts **no card on any board** until you hand it over.

Type the question and what you already know, and add links, artifacts, files of the project or
screenshots as context. **Thorough** (the default) splits the question into several threads and checks
the key claims against their sources; **Quick** keeps it to one or two threads. **Model** picks the
Claude Code model it runs on (your project's default unless you change it). **Start research** opens the
new record with its Agent panel on the research conversation; the strip under the header says
"Researching…" while it works.

**What the agent reads.** The project, **read-only** (it can never edit a file, commit or run your
checks), the web through your own Claude Code CLI, and its own subagents
working in parallel: one reads the code, one searches the web, one checks claims against their
sources. The agent searches with WebSearch and reads a page with WebFetch. With some sign-ins Claude Code gives
the main conversation no WebFetch; the agent then reads the page through Claude Code's `web-fetch`
subagent, which you see as a subagent in the conversation. Its other subagents have WebFetch either way. This is
the same in every mode; the mode only decides who is asked.

The subagents that search the web and check claims also have a reader of oIDE's own, in the desktop app and when you use oIDE in a browser.
It gives them the page word for word, with its headings, tables and links, instead of a summary, so quotes in the record are the
page's own words. A long page is read in parts. PDFs, such as standards, papers and data sheets, are read page by page, so the
record can name the page of a quote. A scanned PDF, which holds only pictures of its pages, cannot be read, and neither can one that is locked with a password or larger than 25 MB. Pages that a script draws, that need a sign-in or that keep automated readers out
do not open this way; the subagent then tries WebFetch or another source. The reader does not work on a computer that
reaches the web only through a proxy.

The agent is told never to put your code, file contents or
secrets into a search or a URL. Research runs on Claude Code only.

**Pages drawn by script.** Some pages, such as price tables and app interfaces, show little when they are only read. Its subagents
can open those in a hidden browser of oIDE and get a picture, the visible text and the links. The desktop app has that browser built in. A server
needs [a browser with its sandbox on](/guide/run-on-a-server#let-research-agents-open-web-pages).

**Web pages are kept away from your secrets.** A web page can hold text written to give an agent orders. So the
subagents that read web pages have no terminal and cannot use your [vault](/guide/screens/vault#research-agents), and the one
that searches the web cannot read your project either. The research agent itself does not open pages with oIDE's
reader or hidden browser; it gets a report. Such a report can still carry an order from a page, so when the research agent
asks for an entry of your vault, **Allow once** is the safest answer: you are asked again each time. With **This session** or
**Always** you are not.

**When it asks you.** In **Edit automatically** and **Auto** it and its subagents search and read pages without
asking (in Auto, Claude Code's own check can still block a call). In **Manual** and **Plan** you are asked before
every search and every page, whether the agent or a subagent opens it. It **never runs in
Bypass**, even with Allow Bypass on: it reads pages from the open web. When something only you can
answer would change what it researches, it asks a question first; the strip then says "The research agent
has a question for you", and **Answer** takes you to it: the Agent panel shows that conversation at its latest
message, with the cursor where you answer (the question's options, or the message box when it asked in plain
text) and an outline around it for a moment. When it waits for a permission instead, the request is
highlighted and nothing is allowed until you choose. The research goes on once you answer.

**Where the record lives.** A research record is a doc with a **Research** badge, under the **Research**
tab of the grid (Docs leaves it out). `doc.md` is the report (Question, Summary, Findings, Options,
Recommendation, Impact on the project, Risks, Open questions, Next steps), every claim citing a source
such as `[S1]`; `sources.md` numbers the sources. **Keep it in** picks Personal (the default) or the
project's repository, and it is filed in the folder you are in (or the board's folder when started from
a board). Every write is a new version, so History, Compare and Restore work as for any doc, and the
details pane shows the question and the artifact it was started from. Ask follow-up questions in the
same conversation; the agent updates the record.

**Hand it over.** When the record is ready, use its header (or More actions, or the details pane):

- **Plan cards…** opens the board's Plan with an agent dialog with the record as context and a goal
  that asks for what the research recommends; the board it was started from is preselected. The cards
  land in the plan column as usual.
- **Create design…** makes a new design next to the record, whose agent starts from it.
- **Write doc…** makes a spec, PRD, ADR or summary from it, with its own agent.

You can also ask in the research chat ("create the cards", "write the spec"): the research agent
cannot do it itself, so oIDE asks you before it starts the agent that does.

## Acceptance criteria on board cards

A board card's description is free Markdown. To say how the work will be judged, add a heading
**Acceptance criteria** followed by a list:

```md
## Acceptance criteria

- [ ] Reloading the page keeps you signed in.
- [ ] Signing out clears the session on every tab.
```

**Add acceptance criteria**, under the description in the card panel, appends that heading and an
empty item for you. An agent started from the card is told the criteria are how its work will be
judged. Only the list directly under the heading counts; examples inside code blocks are ignored.
Nothing is required: a card without criteria works as before.

When you request an independent review of that agent's work, the reviewer must answer each criterion
(met or not, with a note); any unmet criterion makes the review fail. Review shows "3 of 4 criteria
met" with each note, the agent's tile on the Wall says "Review: fail · 1 of 4 criteria unmet", the
card shows the answers next to the agent, and **Send feedback** gives the unmet criteria to the
agent first. If you change the card's criteria after the agent started, Review says so: the reviewer
judged the criteria the agent was given.

## Sketch what should change

The quickest way to say what a screen should look like is to draw it. Next to **Attach file** in the
Agent panel there is **Sketch** (the pencil): it opens a large canvas where you draw boxes, arrows and a
few labels. **Attach sketch** (Ctrl/Cmd+Enter) adds the drawing to your message as an image,
`sketch.png`, dark lines on white, the same as a pasted screenshot.

- Click the sketch in the attachments (or its pencil, **Edit sketch**) to change it before you send;
  attaching again replaces the image.
- Esc or **Cancel** with something drawn asks before it throws the drawing away. Clicking outside the
  canvas never closes it.
- The drawing is not saved anywhere: it lives only as long as the message you have not sent yet. To keep
  a drawing, make a whiteboard artifact instead.
- Sketch is also next to Attach in Focus, the Wall's reply box, Spawn and Plan with an agent.

## How agents use them

Every agent gets oIDE's own MCP server, with the tools `artifacts_list`, `artifacts_read`,
`artifacts_write` and `artifacts_create`. They work with all the files of an artifact, not only the
entry. Every call is logged, which fills "Agents using it".

## Older imports with no content

An import made by an older oIDE from a link alone has no content. Its card says **Import has no
content**, and opening it shows a panel with **Retrieve with an agent** (the same retrieval as
above), **Choose files…** (replaces the empty import), or delete. **Open in claude.ai** appears only
for artifacts that came from there.

Details: [screen-artifacts](https://github.com/frostlogic-ab/oIDE/blob/main/docs/wiki/pages/screen-artifacts.md).
