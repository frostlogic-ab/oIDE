# Screen: Review changes

Design: [../raw/design/Review.dc.html](../raw/design/Review.dc.html). Route `review { agentId, path? }`, reached from
[Source control](screen-source-control.md) (Review buttons, Ready to review) and the Wall tiles. Code:
`apps/desktop/src/renderer/src/screens/Review/`. Diff semantics: [git-worktrees](git-worktrees.md).

## Layout

- Header title slot: breadcrumb `Source control / <project> / Review: <title>` (registry `customTitle`).
- Left (260px, "Changed files"): "8 files changed" with +/− totals, one button per `FileDiff`
  (current = accent dot, viewed = small check and dimmer text; names drop a leading `src/` as
  drawn, full path in the tooltip), Unified / Split toggle (`aria-pressed`).
- Right-click a file in the list, or press the Menu key / Shift+F10 on it (`useContextMenu`,
  [design-system › Right-click menus](design-system.md#right-click-menus); surface `review_file`), for
  "Actions for <path>": **Open in Files** (→ Files with `{ root: worktree, path }`, as "Open in editor";
  disabled with a title giving the reason for a deleted file or when the agent's worktree is gone),
  **Copy relative path**, **Copy full path** (worktree + path), **Reveal in File Explorer / Finder /
  Open containing folder** (`shell.revealPath`; disabled like Open in Files), then **Mark as viewed** /
  **Mark as not viewed**, which toggles the same Viewed state as the checkbox (`review.setViewed`)
  without opening the file. The row shows `bg-selected` while its menu is open.
- The optional route `path` (set by clicking a changed file in the Focus Inspector's Changes tab) selects that file when Review opens. It is applied once per navigation, so picking another file afterwards sticks, and it falls back to the first file when the path is not in the diff.
- Middle: file path, Viewed checkbox (`review.setViewed`, initial state from `review.viewed`),
  "Open in editor" (→ Files with `{ root: worktree, path }`), then the diff.
- Right (`SummaryPanel.tsx`): status, title, `worktree <short branch> → <base>`, [The card](#the-card), Agent's summary,
  a **Needs a person** block (amber) when `AgentSummary.needsPerson` is set: up to five matched files
  (click → jump to the file) each with why (`humanPathReason`: "matches `<pattern>` (built in / your
  settings / this project's .oide/config.json)", "changes the scripts of package.json", "the changes
  could not be checked") and "and N more" ([human-paths](human-paths.md)), shown with every gate
  outcome (a failed gate's Verification headline reads "Gate failed · needs a person"; the merge
  confirmation lists the paths too),
  and Checks the agent ran (from `AgentSummary.review`, the `submit_for_review` payload), Your
  feedback list (click → jump to file/line), Send feedback to agent, then Open pull request and Merge
  into main, the one that lands the work first ([The main button](#the-main-button)). Under the agent's checks sits **Checks oIDE ran** (below).

## On a phone

Under 700px ([phone](phone.md)) Review shows one part at a time, with a switch on top (`PartSwitch` in `phone.tsx`):
**Files** with the number of changed files, **Diff**, **Summary** with the number of comments. Choosing a file, or a comment in
Summary, goes to Diff. All three parts stay mounted (`ResizableAside`'s `part`, [phone › Parts](phone.md#parts-one-at-a-time)), so
the place in the diff, a half-written comment and an open check output are there when you come back.

- **Files** says "No changes yet" and why under "0 files changed" when there is nothing to review; a wide window says it in the diff.
- **Diff** is always unified. Split is not offered; the saved choice is kept for a wide window. Long lines wrap, so nothing
  scrolls sideways.
- **The comment box** stands under the diff, not in it, so it stays above the keyboard: box and buttons fit in a window 420px
  high, with their line in view. Viewed, Open in editor and the step buttons make room while it is open.
- **Summary** scrolls; Send feedback, Open pull request and Merge stay at its bottom (group "Decide", 60% of the height at most).
- **A check's output** scrolls inside itself, 40% of the visible height at most. **The merge dialog** keeps its buttons in view and
  scrolls its body; file names in it wrap.
- **Compare with design** puts the design under the screenshot ("One above the other"), or over it with the slider.
- The breadcrumb leaves the project's name out.

By touch, at any width: diff rows are 32px high at least, and these are shown because their other ways need a mouse or keys:

- **Step buttons** under the diff (`StepBar`): previous and next file, previous and next change, with "File 3/3" and "Change 1/3".
- **···** on each file ("More for <path>") opens its right-click menu (`useContextMenu().openFrom`).
- **Edit** (pencil) on an unsent comment of yours opens it in the box again; saving sends `review.updateComment { commentId, body }`.
  Main refuses a comment that was sent or deleted meanwhile (`not_found`), and a reviewer's.
- **Cancel** on a comment with text asks first ("Throw this comment away?", Keep writing / Throw away). With a mouse Cancel
  discards at once, as before.

Telemetry: no new event; the ··· menu counts as `context_menu_opened`. Not checked on a real phone.

## The card

Work that came from a board card shows what was asked for above the agent's summary (`CardBlock.tsx`, a region
named "The card"). The renderer asks `review.card { agentId }` (`CardChangeService.cardFor` in main) and asks again
when that board changes. The card is the one Autopilot started the agent for (`agent.autopilot`), else the one the
agent was found on when a person started it from a card ([kanban-boards](kanban-boards.md#board-changes-reach-the-agent)).

- **Title**: a link that opens the card on its board (`CardLink` in `components/CardLink.tsx`, shared with the Board
  row of [Focus › Details](screen-focus.md)).
- **Acceptance criteria** as the card reads now, a plain list that says nothing about met or unmet. Once a verdict has
  criteria, the reviewer's checklist ([Request a review](#request-a-review)) takes the list's place here and is not
  repeated under the verdict. A card without criteria says so.
- **The card changed**: `CardChangeNote` sits right under the block. When it names the criteria, the checklist leaves
  its own "The card's criteria changed since this agent started" out, so it is said once.
- **Deleted** (the card or its board): the last title oIDE knew, "This card was deleted." and no link; a verdict's
  results stay.
- **Not readable**: an Autopilot agent's card still opens from its mark, with "Couldn't read the card's acceptance criteria."
- Work without a card, or whose card a person unlinked from the agent, has no block; a verdict's checklist then stays
  under the verdict.

Telemetry: `agent_card_opened { from: review | focus }` ([telemetry](telemetry.md)). Tests: `SummaryPanel.test.tsx`,
`card-changes.test.ts`.

## Unified diff (`diff.ts`, `UnifiedDiff.tsx`)

- `parseHunks(patch)` numbers lines from the hunk headers (same rules as `@oide/git` `parseHunks`).
- One 44px number column with the new-side number; removed lines have none (canvas). Colours:
  hunk header `#131822`/`#9AA3AE`, context `#B8BFC9`, add `#12261D`/`#A8E0C6`, del `#2A1618`/`#F4B8B8`.
  Text is "marker + space + code".
- Click a line (or its number button, "Comment on line N") → inline box "Your comment on line N ·
  goes to the agent", Cancel / Add to feedback (Ctrl/Cmd+Enter, Esc) → `review.addComment
  { agentId, path, line, body }`. Removed lines comment with their old number ("removed line N").
- A half-written comment is a draft kept per file, side and line (`index.tsx`): clicking another
  line or switching file keeps it, and reopening that line restores the text. A line with an unsent
  draft shows a small accent dot and its button reads "Comment on line N (draft)". Esc closes the
  box and keeps the draft (a reflexive Esc loses nothing); Cancel discards it, a successful add clears it; drafts reset when the agent changes and are not
  kept after leaving Review.
- Another file opens at its top.
- Existing comments render inline under their line (sent / not sent yet, delete while unsent →
  `review.deleteComment`).
- Over 400 rows the list is virtualized (`@tanstack/react-virtual`, measured rows).

## Split (`SplitDiff.tsx`)

Monaco's diff editor, lazy-loaded from `screens/Files/monaco/setup.ts` (local package, editor
worker inlined as a blob; see [screen-files](screen-files.md)). Modified side = `files.read` of the
worktree copy, original = that content with the patch reverse-applied (`reverseApply`). If the read
fails, both sides are rebuilt from the hunks with blank padding so line numbers still match
(`sidesFromHunks`), and a note says only changed parts are shown. Unchanged regions are folded.

## The main button

The large button is the way the work lands; the other way is the smaller secondary button under it (2026-12-27).

| Work | Main button | Secondary |
|---|---|---|
| Pull request or Manual, pull requests possible (or not known yet) | Open pull request | Merge into `<target>` |
| Merge into main | Merge into `<target>` | Open pull request |
| No pull request possible (`git.prAvailable` false), any mode | Merge into `<target>` | Open pull request, disabled, with main's reason and its fix under it |
| An open or draft pull request, any mode, with or without `gh` | Push to pull request #n, or View pull request #n | Merge into `<target>` |

- The mode is Settings › Projects › How work lands (`landingModeOf`). So there is never a disabled main button while
  another way to land works. View of a closed pull request needs no `gh`, so it stays enabled.
- The merge status line ("Behind main by 2 commits") stays right above Merge, wherever Merge is.
- The landing note sits under the main button. While oIDE lands the work itself (`useLandsWithoutClick`: Verified and
  taken by the merge queue or landing as a pull request, or still in the gate with nothing else in the way) it adds
  "No click needed: Merge into main does it now." Work that failed, needs a person, conflicts or waits behind a hold
  does not get it. Work out of the merge queue shows its last error and the next try, or that oIDE stopped
  ([verification](verification.md#landing-retries)); a missing git identity shows the two commands to run. In Pull request mode without `gh` the note is left out: it would not be true.
- Merge opens the same question first in every case ([Merge conflicts](#merge-conflicts)).

Tests: `SummaryPanel.test.tsx`, a case for each mode.

## Decisions

- Send feedback → `review.sendFeedback { agentId }` (main bundles unsent comments into one
  `review-feedback` message); label becomes "Feedback sent · agent is revising". Disabled while there
  are no unsent comments.
- Open pull request → `git.openPr { agentId }`, then opens the URL. Main writes the title and body
  to the project's own conventions (`packages/git/src/pr-draft.ts`): the agent's draft from
  `submit_for_review` (`pr`) when it gave one; otherwise the project's PR template
  (`.github/pull_request_template.md`, root, `docs/`, or a `PULL_REQUEST_TEMPLATE/` folder) with the
  summary under its Summary/Description heading and the checks as a task list under its testing
  heading, or summary + checks without a template. When the project uses Conventional Commits
  (commitlint, release-please or semantic-release config, a PR-title workflow, or 60% of recent
  commits) the title gets a `type(scope):` from the branch's own commits or the title's words.
  The Wall tile's Open PR takes the same path. Both buttons stay `loading` (spinner, disabled,
  `aria-busy`; "Opening…" / "Opening PR…") until `shell.openExternal` resolves, so the slow push,
  `gh pr create` and browser hand-off cannot start a second PR. With an existing PR it reads "View pull request #n". When `git.prAvailable`
  answers `available: false` it is secondary and disabled, with the reason and its fix ([The main button](#the-main-button)).
  Since 2026-11-29 `git.openPr` first commits the worktree's uncommitted files on the agent's behalf
  (as Merge locally and Push to PR do), so the PR holds the whole change Review showed; it used to
  push commits only. Not in the project folder, and refused (`conflict`, "still working") while the
  agent is starting, running or waiting on a permission with uncommitted files, unless the branch
  already has an open PR: then its commits still go up and that PR comes back (`existing`), the
  files wait for Push to PR. Open pull request and Push to PR run one at a time per agent
  (`serialPush`), so a click and the PR auto-fix push never commit or merge in the worktree at once.
- Push to pull request (2026-11-26): once the branch has an open or draft PR, follow-up work (the
  agent continued after the PR and committed more, or left new files uncommitted) goes up to the same
  PR. Review reads `WorktreeInfo.unpushed` (commits the branch's own remote branch lacks: the upstream
  when it carries the branch name, else `origin/<branch>`, because a worktree made from `origin/main`
  tracks `origin/main`) and `WorktreeInfo.uncommitted` (files in `git status`). With either, the primary
  button is **Push to pull request #n** with a note ("Not on pull request #n yet: 2 new commits and 1
  uncommitted file. oIDE commits the files for the agent first."), and View pull request #n sits under
  it; up to date, or while the push state is unknown (worktree not loaded yet, or no remote branch for
  it known locally), only View pull request #n shows (`hasPendingForPr` in `gitStore.ts`). `git.pushToPr { agentId }` commits leftover files on
  the agent's behalf (subject from its latest review summary, `Oide-Agent` trailer, like Merge locally),
  then pushes the branch; it never opens a PR (no open/draft PR → `conflict`) and refuses to commit
  under a working agent (starting, running, needs permission) so it never catches half-written files.
  When git rejects the push because the PR branch moved on the forge (a commit made on GitHub,
  **Update branch**, a co-author's push), main merges `<remote>/<branch>` into the worktree
  (`mergeRemoteBranch`: never a rebase, never a force-push) and pushes again, once; a conflict aborts
  that merge, pushes nothing and reports the files (`conflict`). Only while the agent is not working
  (then the error says it did not merge and to push again once the agent stops), only with the
  agent's branch checked out, and never for a PR branch that was rewritten (force-pushed).
  The PR auto-fix push (CI or conflict fix) takes the same path, so it no longer fails on a moved branch.
  The Wall tile in review shows a **Push** button next to View PR (same command; the toast says how many
  commits went up), only while the worktree has new commits or uncommitted files the PR lacks; the
  tile loads the project's `git.worktrees` for that.
- Comment cards and the inline composer are sized to the visible diff width and stick to its left
  edge, so long lines scroll sideways under them; the diff scroller uses full-width scrollbars.
- The file-list header sums the parsed patches; the Wall, Source control and Ready to review read
  `AgentSummary.diff` / `WorktreeInfo.diff`. Both come from the same git diff in main; the mock keeps
  them equal (`lib/mock/mock.test.ts`).
- Merge locally: confirm dialog → `git.mergeLocal`. The dialog predicts first (see
  [Merge conflicts](#merge-conflicts)); main is never left mid-merge. After a successful merge
  (toast "Merged X into main") Review goes to Source control, but only while the route is still
  this agent's Review and main has archived the agent (it does when the branch is fully merged).
  A merge that left the agent live keeps Review open; if the archive event lands after the reply,
  Review shows the agent as merged and archived (below). The merge only lands in the local
  checkout, so when the main checkout's branch is the target and has an upstream, the toast carries
  **Push <target>** (`runSync(projectId, 'Push')`: a diverged or rejected push leads to the
  rebase-or-merge dialog, see [screen-source-control](screen-source-control.md)). `git.mergeLocal`
  commits the worktree's pending files first and, like Push to PR, refuses that commit under a
  working agent (2026-11-29). The call, its toast and the Push offer are in `lib/mergeAgent.ts`, shared with
  [merging from the line](screen-wall.md#merging-from-the-line) (2026-12-27); the dialog and Ask to resolve are Review's own.
- An agent that is no longer live (merged, discarded or archived, including a PR the watcher
  archived as merged) is looked up in the archive as Focus does (`useArchive` `byId`, then
  `fetchOne`; a spinner while it loads). Review then says "<title> was merged and archived" (or
  discarded / completed / archived, by reason) with **Open in Focus** (read-only). "This agent is
  gone. It may have been removed." is only for an agent the archive doesn't know either.
- An artifact agent (`summary.artifactId`, 2026-11-29, [ADR 0026](../../adr/0026-artifact-agents-end-ready-for-review.md))
  has no branch, diff, PR or merge: Review says "<title> works on an artifact" with **Open artifact**.
- An agent that worked in the project folder (`workIn: 'project-folder'`, or an older summary with a
  folder but no branch: `worksInProjectFolder` in `Wall/logic.ts`, 2026-11-29) has no branch of its
  own and its base is the commit it started from, so Merge locally and Open pull request do not
  apply (main refuses both). Its changes are already in the checkout, so the panel shows "project
  folder" under the title and acts on the checkout's sync state (`git.sync`) instead. The steps are
  **Commit in Source control** when files are uncommitted, then **Push N commits on <branch>** (or
  **Pull**, which opens the rebase/merge dialog when diverged, via Source control's `runSync`), and
  **Archive session** (primary once everything is pushed). The Wall tile hides Open PR for these agents.
- Nothing to push (2026-11-26): when the diff is empty (committed, uncommitted and untracked), the
  worktree is known with `ahead: 0` and there is no PR, Open pull request and Merge locally are
  replaced by **Archive session** (`agents.archive`, then back to the Wall) with a note saying there
  is nothing to push against the base. While the agent still works (not `canArchive`) the button is
  disabled and the note says to archive once it stops. Archived sessions can be unarchived from
  Wall › Archived.
- Work pushed to a pull request opened before the agent (`summary.pushedTo`, 2026-12-09): an agent asked to
  fix an open PR (its conflicts, say) checks it out and pushes to that PR's branch itself, so its own
  `oide/…` branch never gets a PR. Main notices without network: the worktree's HEAD is the tip of
  `<remote>/<branch>` for a branch that is neither the agent's own nor its base (`pushedElsewhere` in
  `@oide/git`), and gh names that branch's PR (`GitService.notePushedTo`, run when the agent's turn ends, on
  each `git.worktrees` and before landing; an open PR of its own wins). Review then shows **View pull
  request #n** and **Archive session** with "<title> pushed its work to <branch>, the branch of pull request
  #n. It lands through that pull request: there is nothing to open a pull request for or merge from this
  worktree." Open pull request, Merge locally, the merge forecast and the landing note are hidden; the tile
  and Focus show View PR #n (tile: "Pushed to PR #n" instead of "Behind main by …"). Landing leaves it alone:
  the local merge queue skips it, landing as a pull request opens none, and keep-current does not merge main
  into the worktree. Once seen it stays (later commits are still that PR's work).

## Checks oIDE ran

The summary panel block under "Checks the agent ran" (the agent's claim) shows what oIDE measured
([verification](verification.md), [ADR 0033](../../adr/0033-measured-checks-from-the-projects-checkout-accepted-by-a-person.md)). Data: `AgentSummary.checksRun`, `checks.forProject`, `checks.changed`.

- A row per check: name, status (pending, running, passed, failed with the exit code, timed out,
  cancelled) and duration. **View output** opens a mono panel with the last 64 KB, as plain text
  (`checks.output`, read on demand, never HTML or a link).
- **Flaky**: a check the gate ran once more after it failed or timed out, and that passed then
  ([verification](verification.md#flaky-checks-one-rerun-before-a-send-back)), shows an amber check icon,
  a "Flaky" chip (warning colour, `Badge tone="warn"`) and "Failed, then passed on a rerun"; it counts as
  passed. One that failed again says "failed again on a rerun". For both, View output shows the two
  outputs, headed "First try (failed)" (or "(timed out)") and "Rerun (passed)" / "Rerun".
- **Run checks** (nothing ran yet) / **Run again** (`checks.run`), **Cancel** while queued or running
  (`checks.cancel`). Refused with the reason while the agent is working, or for an agent in the
  project folder.
- **Changed since these checks ran** when the worktree's fingerprint differs from the one recorded
  after the run (`checks.changed`; [git-worktrees](git-worktrees.md#worktree-fingerprint)).
- A run that waits shows why: for the machine, for a slot, or "The project's checks changed: accept them
  above" with the new list in its rows; the accept banner then appears in the open panel
  ([verification](verification.md#a-changed-list-reaches-waiting-work)).
- **Checked together** (`GateBatchNote.tsx`, words in `packages/protocol/src/gate-batch.ts`): a run that was part of a
  [gate batch](verification.md#gate-batches) has a card above its rows with how it ended for this agent: "Passed together
  with 2 others"; "Failed when checked on its own" with the time of the run below, whose rows and output are this work's
  alone, and whose failure the gate found it to be: its own (red), main's ("…, and main fails too"), not settled, or
  still being compared with main; or, cleared after its batch failed, "Passed with 1 other; the failure was <title>'s" ("Passed when checked on
  its own" when alone). Fast checks that passed alone first are named (`pre`), and a run one of
  them stopped says only the fast checks ran (`fastOnly`). Under it the other members as links to their agents ("An agent no longer on the Agents screen" for one
  that left) and the stacked commit, for the group that passed and for the batch that failed. While it goes on: "Being
  checked together with 2 others", "Finding which change failed", or "Waiting up to 2 min for more submissions…". Dev
  mock: `?checks=batch-done&review=a-webhook` (and `?checks=batch` for the Wall and the status bar).
- The accept banner ("This project has checks. oIDE runs them on agents' work once you accept them." the
  first time, "This project's checks changed" [after an accept](verification.md#first-time-or-changed)) lists the commands with **Accept**
  (`checks.accept`); nothing runs until it is accepted. Untrusted project: a line says checks need a
  trusted project, linking to that project in Settings › Projects. No checks declared (trusted project): a compact `EmptyState`
  "Declare your check commands and oIDE runs them on every submit." with **Declare checks…**
  (Settings › Projects, on the project's Checks).
- The Wall tile's review line reads "oIDE checks: 3 of 3 passed" (with " · 1 flaky" when a check
  passed only on the rerun; flaky checks count as passed), "1 of 3 failed" or "running…"
  ([screen-wall](screen-wall.md)).
- A run starts on its own when the agent submits (Settings › Agents switch, on by default). It is the
  first step of the [verification gate](#verification-gate): failures are sent back to the agent, after
  one rerun of the failed checks (Settings › Agents › Rerun a failed check once, on by default; a run
  from **Run checks** / **Run again** never reruns).

## Evidence

[ADR 0041](../../adr/0041-evidence-screenshots-of-the-running-app.md). Under the checks, when the agent passed screenshots of its running app as `evidence` to
`submit_for_review` (`EvidenceBlock.tsx`): "Evidence · 3 screenshots", a grid of thumbnails with
their captions (the agent's words, shown as text), each a button that opens the image large in the same
preview as message attachments (`ImagePreviewDialog`). Images come from main on demand
(`review.evidence { agentId, id }`, only ids on that agent's review, checked as PNG); one that is gone
(the agent was archived) says so in its place. The Wall review tile shows "3 screenshots" next to the
diff stat. Tests: `Review.test.tsx`, `Wall.test.tsx`, `e2e/evidence.spec.ts`.

### Compare with design

ADR 0041 amendment "Review compares with the design". When the agent's board card links a design
([kanban-boards](kanban-boards.md#designs)), each screenshot gets **Compare with design** under its
caption. It opens a dialog with the screenshot ("Built") and the design rendered by main at the
screenshot's width ("Design v7": the design's version at render time), so both show at the same scale.
The width is the CSS width the page was captured at (`EvidenceImage.pageWidth`, kept beside each capture),
not the PNG's pixel width, which differs on a display scaled above 100% or after a capture is scaled down
to the size limit. Each image is shown at most at that width (a phone screenshot stays at 1:1):

- **Side by side** (the default): the two images in two equal columns, top-aligned, scrolling together.
- **Overlay**: the design over the screenshot, revealed from the left up to a slider ("Design shown",
  0 to 100%); the slider's own arrow keys, or ← / → anywhere in the dialog, move it by 5%.
- A card with more than one design gets a **Design** picker (the first available one is chosen).
- **Page**: the design page the screenshot's caption names (the builder is asked to caption each with
  the page it matches, e.g. "Settings: matches pages/settings.html"; `pageFromCaption` takes the longest
  page path written whole in the caption, else a unique file name), else the design's entry. A picker
  lists the entry and the design's other `.html` / `.svg` files when there is more than one.
- A linked design that was deleted says "The linked design was deleted."; one the board's project can no
  longer see (another project, a repo design of an untrusted project) says "The linked design is not
  visible to this project." Neither is ever sent to main to render.

The list comes from `review.designs { agentId }` (the designs on the cards the agent is linked to, and its
Autopilot card: available with title, version and pages, deleted or hidden; whiteboards are left out). The image
comes from `review.designShot { agentId, artifactId, width, page? }`, which main refuses for any design not
linked on that agent's card (`DesignCompareService`, `services/design-compare.ts`), renders like
`artifact_capture` (the same hidden window, the artifact's own CSP) and caches per design version, width
and page. Code: `DesignCompare.tsx`; tests: `Review.test.tsx`, `design-compare.test.ts`, and
`e2e/design-compare.spec.ts` (real Electron: a two-page design linked on a card, the agent's screenshot of
its settings page, the design's settings page rendered by main beside it at the same width). Telemetry:
`review_design_compare_opened { mode }` on opening (side by side) and on each mode switch.
Dev screenshots: `?review=a-webhook&compare=1` in the browser mock gives that review two screenshots and a
linked design (`lib/mock/compareDemo.ts`); add `&click=Compare with design: <caption>` to open it.

## Merge conflicts

"If there's a conflict, send it back to the agent to solve, then I click Merge again" (2026-11-25).

- **Predict before merging.** Opening "Merge into main?" calls `git.predictMerge { agentId, refresh:
  true, withMainStatus: true }` (main: `git merge-tree --write-tree` between the main checkout's HEAD
  and the agent branch, no checkout touched; see [git-worktrees](git-worktrees.md#merge-overlaps-remote-prs-commit)).
  - Clean: "Puts this work into main on this computer. It merges cleanly." Primary: Merge. The git command
    is a detail under it: "Runs git merge --no-ff <branch> in the main checkout, on main @ abc1234."
  - Conflicts: "Merging will conflict in 3 files: a.ts, b.ts, c.ts and 1 more.", the file list (binary
    and submodule files badged), primary **Ask agent to resolve**, secondary **Merge anyway** (which
    still stops and aborts as before). The button label is fixed (agent titles are free text and
    pushed the footer out of the dialog); the note above it and the button tooltip name the agent.
  - Unknown (git older than 2.38): the reason, "If it conflicts, the merge stops and main stays as it was.",
    and Merge stays the action.
  - **Not Verified** (2026-12-27; `mergeGate` in `verification.ts`): when the project has checks and the work
    is not Verified, an amber note comes first and the button reads **Merge anyway**; merging stays possible.
    "Its checks failed", "Its checks are still running", "Its checks did not run"; any other state uses its Wall
    badge's label (In review, Fixing checks, Checked, needs a person, Main fails this check too; Gate failed when
    only the review failed). Work changed since it was Verified says "It changed after it was verified". When the
    gate never looked at the work, the last run of Run checks says it ("Its checks passed, but it is not Verified").
    A project without checks gets a neutral "This project has no checks" (an untrusted one: "oIDE runs no checks
    here: this project is not trusted") and Merge. Not shown when the merge would conflict or stopped on conflicts.
  - Uncommitted files in the main checkout are listed up front ("The ones this merge touches are set
    aside (stashed) for the merge and put back after it."). Merge recovers on its own (2026-11-25:
    "oIDE should automatically recover by stashing, merging and then unstashing"): `git.mergeLocal`
    stashes only the files in the way, merges, re-applies the stash and returns `autoStash { files,
    restored, note }`. The toast reads "Merged <branch> into <target>. Your uncommitted changes to …
    were set aside for the merge and put back." When they clash with the merge, the toast is a warning:
    the files are left as merged and the changes stay in the stash `oide: local changes set aside to
    merge <branch>` ("run git stash pop in the project folder to bring them back"). See
    [git-worktrees](git-worktrees.md#merge-overlaps-remote-prs-commit).
- **A merge that stops anyway** (prediction missed it, or could not run) shows "The merge stopped on
  conflicts" with the same **Ask agent to resolve** (`source: 'merge'`; main remembers the files
  the merge reported). When the agent cannot be asked, the old "Hand them to a new agent" (Spawn with
  the files as context) is offered instead.
- **Ask agent to resolve** → `git.askToResolve { agentId, source }`. Main re-predicts, then sends a
  `merge-conflicts` message (built in main only; `agents.send` refuses that kind) that the transcript
  shows in full under "Sent by oIDE": target branch and commit (`main` @ abc1234, or the commit on a
  detached HEAD), the conflicted files (binary / submodule notes), run `git merge <target>` in its own
  worktree (local refs are shared, no fetch; a remote-tracking target says fetch first), resolve
  keeping both sides' intent, run the project's checks, commit the merge, `submit_for_review` again;
  never rebase or force-push, never touch the main checkout, never `git merge --abort` without saying
  why. A stopped, interrupted or done agent is resumed with `--resume` (queued under Max running); a
  paused one is resumed; an archived one is unarchived first. Not offered (`canAsk: false`, reason
  shown) when its worktree is gone or the session cannot resume; an agent in the project folder has
  no branch, so nothing is predicted. Bypass agents are allowed (always in a worktree); untrusted
  projects keep their git restrictions (the prediction runs with the repo's exec config neutralised).
- **While it resolves**: `AgentSummary.mergeConflict { target, targetSha, files, sentAt }` puts a
  "Resolving merge conflicts" badge on the Wall tile and in Review ("Sent 2 conflicted files with main
  3m ago"); the activity line reads "Resolving merge conflicts". The reducer clears it when the lead
  submits for review again (back in Ready for review). Nothing merges on its own: the user clicks
  Merge again.
- **Freshness.** `stores/mergePrediction.ts` keeps one prediction per agent, loaded on mount and
  refreshed (debounced 400 ms) on `git.changed` for its project; main caches each answer per (HEAD,
  branch) commit pair, so renders never run git. Review shows "Up to date with main" / "Behind main by
  2 commits, would conflict in 1 file"; Ready-for-review tiles and Source control › Ready to review
  show the short form ("Behind main by 2 · would conflict"). If main moved while the agent worked,
  the next dialog predicts the new conflict and offers the same action.
- Telemetry: `merge_conflict_predicted`, `merge_conflict_sent_to_agent`, `merge_conflict_resolved`
  ([telemetry](telemetry.md)); never file names.
- Tests: `packages/git/test/predict.test.ts` (conflicts, clean, after resolving, binary and
  modify/delete, detached HEAD, old-git fallback, dirty main), `test/integration/merge-conflicts.test.ts`
  (live, stopped, archived, queued at Max running, worktree gone, project folder, message content),
  `MergeDialog.test.tsx` (dialog states), `e2e/merge-conflicts.spec.ts` (fake agent resolves, dialog
  then predicts clean).

## Load errors and sending feedback
- When `git.diff` fails, the main pane shows "Couldn't load the changes" with the message and a
  "Try again" button (`review.reload()`) that stays mounted, reading "Trying again…", while it retries. "No changes yet" appears only when the diff loaded and is empty.
- The send button in the summary reads "Send N comments to agent" and is enabled only while comments
  are pending. After a send with nothing pending it is disabled and a polite live region says
  "Feedback sent · agent is revising"; a new comment brings the button back.

## Request a review

[ADR 0034](../../adr/0034-reviewer-agents.md), [verification](verification.md). The summary panel offers
**Request a review**: an independent, read-only reviewer agent reads this agent's branch and hands back a
verdict. The renderer asks `review.reviewerState { agentId }` and shows:

- The button, disabled with the reason as its tooltip and a line under it when the review cannot start
  (the agent is still working, runs in the project folder, its project is untrusted,
  it has no changes, or a review already runs). `review.requestReview { agentId }` commits the agent's
  pending files first, then starts the reviewer.
- While it runs, "Reviewing…" with a link to the reviewer in [Focus](screen-focus.md); the reviewer also
  has a tile on the Wall ([screen-wall](screen-wall.md#reviewer-agents)).
- The verdict (`AgentSummary.reviewVerdict`): Pass or Fail, the CLI that reviewed ("Reviewed by Antigravity";
  "Reviewed by the same CLI (Claude Code): Antigravity is not signed in" when the CLI Settings › Agents › Reviewer
  asked for could not run, `reviewedByLine`; [cross-vendor review](verification.md#cross-vendor-review)), the
  findings by severity (blocker, major, minor), the summary, and "Changed since this review" when `changedSinceReview` is true (the branch or
  its uncommitted files moved since the reviewer read them).
- When the work had acceptance criteria ([kanban-boards](kanban-boards.md#acceptance-criteria)), the
  verdict has a checklist "3 of 4 criteria met" (`CriteriaChecklist.tsx`, a group named by that line), shown in
  [The card](#the-card), or with the verdict for work without a card:
  each criterion as reviewed, met (green check) or not (red cross, "Not met:" for screen readers), with
  the reviewer's note, all plain text. "The card's criteria changed since this agent started" when the
  card no longer has the criteria the builder was given. A verdict without criteria shows as before.
- Send feedback sends the unmet criteria first (once), even with no comment: the button reads "Send 1
  unmet criterion to agent" while only they are pending.
- The findings also appear in the diff as review comments by the reviewer with their severity
  (`ReviewComment.author = 'reviewer'`); `review.commentsChanged` reloads them. They are unsent like
  your own, and Send feedback gives them to the agent with the prefix "Reviewer (<severity>): ". A finding
  on a file outside the diff is in the verdict summary instead.

### Design check

When the card links a design, the reviewer compared the agent's screenshots with it
([the design check](verification.md#the-design-check)), and Review shows the design verdict under the reviewer
verdict: a group named "Design check" (`DesignVerdictBlock` in `SummaryPanel.tsx`) with one line
(`designVerdictLine`): "Design: matches" (green), "Design: minor differences" (amber), "Design: does not match"
(red), or "Design: Not checked: no evidence" / "Not checked: the design could not be rendered" (quiet grey, never
a failure); "Compared with 2 design renders"; then each difference the reviewer listed, as plain text. A mismatch
fails the verdict, and Send feedback sends its differences once, even with no comment ("Send 2 design differences
to agent"); after that (`designSent`) it is not counted again. A verdict without a design section shows nothing
here. Compare with design ([above](#compare-with-design)) is where a person checks the same pairs by eye.

A verdict never merges, pushes or blocks anything: Merge locally and Open pull request work as before.
When the gate asks for the review itself (Settings › Agents › "Verify work before review", reviewer on),
the same verdict block shows it, with the trigger `gate`.

## Verification

[ADR 0036](../../adr/0036-verification-gate.md), [verification](verification.md#the-verification-gate). The
summary panel has a "Verification" block above the checks, read from `AgentSummary.verification`. It
appears once the gate has run for this agent. Before that, when the gate does not apply
(`gateNotApplying`, mirroring main's `VerificationService.applies`), the block says why in a compact
`EmptyState` "Not verified by oIDE" instead of hiding: an artifact agent or a project-folder agent
("oIDE verifies the work of branch agents only; …", no action), an untrusted project (**Trust this
project…**, Settings › Projects, on the agent's project), or both switches off (**Open Verify work before review…**, Settings ›
Agents). It stays absent for a reviewer agent, an agent without a worktree yet, and a branch agent the
gate will check on its next submit:

- The steps and their outcomes: Checks (running, passed, failed, skipped with the reason) and Review
  (off, running, pass, fail, no verdict, skipped), with the round ("Round 2 of 3").
- While `fixing`: "oIDE sent the failed checks (or the review findings) back to the agent." The agent
  is working on it; nothing to do.
- Under the verdict, once the gate ended: what produced it, in one quiet line that wraps in the narrow panel, "oIDE 0.42.1 ·
  checks list a1b2c3 (accepted) · reviewer Codex 1.3" (`gateProducedByLine` on `verification.producedBy`;
  [verification](verification.md#what-produced-the-verdict-producedby)). Its tooltip has the whole hash,
  where the list was read from (the main checkout or the default branch's commit), whether it was accepted,
  and the reviewer CLI's version. No line while the gate works, nor for a verdict from before oIDE recorded it.
- `verified`: "Verified · <time>", then "Changed since verified" when `verification.changed { agentId }`
  says the worktree differs from the one recorded (the files moved after the gate finished; it needs a
  new submit to be verified again).
- `failed`: the reason (the bound reached, the reviewer ended without a verdict, the account was
  rate-limited, the fix turn ended without a submit, oIDE quit mid-step). Nothing more is sent; the
  user reads the diff and decides, or sends feedback.
- Verified is evidence, not proof: it never enables or disables Merge or Open pull request. Only with
  the project's Settings › Projects › How work lands on "Pull request" does oIDE open the PR itself once
  Verified ([ADR 0038](../../adr/0038-landing-policy.md)); the summary panel then says "Opened by oIDE after
  verification" under the pull request buttons (`summary.pr.openedBy === 'oide'`). Under the buttons, one
  quiet line names the project's landing mode (`landingNoteText`; "Landing: being checked with main and 2 others" while
  the merge queue checks it in a [batch](verification.md#landing-batches)): "Will land as a pull request" (with "once
  Verified" before it is), "Will merge into <base> once checks pass", or "Needs a person: oIDE will not land
  it on its own."; nothing under Manual ([verification](verification.md#how-work-lands-one-choice-per-project)).
- With Settings › Agents › "Keep waiting branches current with main" on, a branch that main no longer
  merges into cleanly (`summary.baseConflict`) gets an amber note under the pull request buttons,
  "Conflicts with main in N files. oIDE did not merge it into this branch.", with **Ask to resolve**
  (`git.askToResolve { source: 'keep-current' }`); the Wall tile shows a "Conflicts with main" badge
  ([git-worktrees](git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent)).
- When oIDE merged main into the branch and every conflict was two sets of added lines at the same spot
  (`summary.keptBoth`), the summary panel has a **Merge of main** section: "Resolved by oIDE: kept both
  sides in N files", each file a disclosure with its hunks (main's lines first, then the branch's)
  (`Review/KeptBothNote.tsx`; [git-worktrees](git-worktrees.md#keep-both-sides-of-addadd-conflicts-keep-bothts)).
  Settings › Projects › "Resolve conflicts where both sides only added lines" turns it off per project.
- With Settings › Projects › "Ask the forge to merge verified pull requests" on, and once oIDE asked
  GitHub to auto-merge the PR (`summary.pr.autoMerge.byOide`), the summary panel says "oIDE asked GitHub
  to merge this when its checks pass." with **Turn off** (`git.autoMergeOff`: `gh pr merge --disable-auto`;
  oIDE then never asks again for that PR). The PR badge shows **Auto-merge on**
  ([ADR 0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge)).

## Keys

`review.nextFile` J, `review.prevFile` K, `review.nextHunk` `]`, `review.prevHunk` `[` (defined with
`keymap.define`, rebindable). Past the last hunk, `]` moves to the
first change of the next file, and `[` before the first one to the last change of the previous file; files without hunks (binary) are
passed over. The step buttons [on a phone](#on-a-phone) do the same.

## Tests

`Review.test.tsx`: hunk numbering, reverse-apply, rendered numbers and colours, click-to-comment,
comment drafts (kept across lines and by Esc, cleared by Cancel / add), an archived agent's "was merged
and archived" state with Open in Focus versus "gone" for an unknown one; `MergeDialog.test.tsx`: a
successful merge goes to Source control once the agent is archived and stays when it is still live,
`review.addComment` arguments (with `side`), removed-line threads, Send feedback, Viewed toggle; the design
verdict under the reviewer verdict (each result, its findings, Send feedback for a mismatch, sent once).

`e2e/phone-review.spec.ts` does all of [On a phone](#on-a-phone) by tapping on the built web app, up to the pull request (a stand-in
`gh`) and the merge, and takes the pictures at 390 × 844 and 360 × 800. The web server takes no screenshots, so its design compare
gets drawn images; `design-compare.spec.ts` has real ones.

## Comment side

`ReviewComment.side` is `old` for a comment on a removed line (its `line` is the old-side number) and `new`
otherwise (default; store column from migration 2). `UnifiedDiff` keys threads by side and line, so a removed-line
comment sits under that removed line, and the summary list and the feedback message say "removed line N".

## Gaps

- The design's summary text differs from the shared fixture's (the Wall uses the shorter one).

## One-time teaching tips

The first time they matter, one-time teaching tips ([design-system › Teaching tips](design-system.md#teaching-tips)) point at: `review.feedback` (Send feedback: click a line to comment, send them all) and `review.merge-locally` (merge without a pull request; conflicts are checked first).

Where each piece of evidence comes from: `review.checks` on the **Checks oIDE ran** heading once a
check has a result (oIDE ran them itself: real exit codes, not the agent's report), `review.verdict`
on the reviewer's Pass / Fail (a separate read-only agent; send its findings back or dismiss them)
and `review.criteria` on the verdict's acceptance criteria (each line is from the card; not met
means the reviewer found no evidence). When they are due together they show in that order.
