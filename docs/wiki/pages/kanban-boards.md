# Kanban boards

Notion-style kanban boards that people and agents work together: an artifact of kind `board`
([ADR 0022](../../adr/0022-kanban-boards.md)). Related: [artifacts.md](artifacts.md) (store, versions,
MCP), [screen-artifacts.md](screen-artifacts.md) (the screen), [mcp-server.md](mcp-server.md),
[telemetry.md](telemetry.md).

## Model (`packages/protocol/src/board.ts`)

One file, `board.json` (`KanbanBoard`, `type: "oide-board"`, `version: 1`), pretty-printed so a repo
board diffs well:

- `columns`: `{ id, name, color }` in display order (1 to 50; names unique, case-insensitive).
- `properties`: `{ id, name, type, options?, showOnCard }`. Types: `select`, `multi_select`, `text`,
  `number`, `date` (`YYYY-MM-DD`), `checkbox`, `url`. Options `{ id, name, color }` (up to 100).
- `cards` (up to 2000), in display order: `{ id, title, column, props, body, comments, agents,
  createdAt, updatedAt, createdBy, blockedBy?, foundOn? }`. `props` maps property id → value (an option id, option ids, text,
  number, `true`); no value is no key. `body` is Markdown (50 000 characters). `comments`:
  `{ id, author ('user' | 'agent:<id>'), authorName?, ts, text }`. `agents`: agent ids started from
  the card (newest last). `blockedBy`: the ids of the cards this one waits for (at most 20; see
  [Blocked by](#blocked-by)). `foundOn`: the card whose agent filed this one with `propose_card` (a link
  only: it never blocks, approves or moves anything; see [Found on the way](#found-on-the-way)).
- `roles?`: what some columns mean, as column ids: `{ queue?, inProgress?, inReview?, done?: [] }`
  (see [Column roles](#column-roles)).
- Colours: gray, brown, orange, yellow, green, blue, purple, pink, red (`BOARD_COLORS`); the renderer
  maps them to hues on the dark UI (`Board/boardModel.ts`).
- `checkBoard` / `parseBoard` check everything the schema can't: unique ids, cards in known columns,
  values that fit their property (select values are that property's option ids), roles that name
  known columns (one role per column, except Done), blockers that are cards on the board, not the
  card itself, not named twice, and no loop. A **file** is mended first (`parseBoard`): blockers that
  are not cards, the card itself or repeats are dropped, loops are broken at the edge that closes
  them, roles on unknown columns are dropped and a column with two roles keeps the first. A git merge
  of two branches can produce those; the board still opens. Operations stay strict.
- A new board (`defaultBoard`) is a product backlog: Proposed, Approved, In progress, In review,
  Shipped, Won't do; Priority (P0–P3), Effort (S/M/L), Type (Build, Fix, Improve, Tech debt); roles
  queue = Approved, in progress = In progress, in review = In review, done = Shipped and Won't do.
- **Older files and older builds.** The model stays `version: 1`; `roles` and `blockedBy` are optional,
  so a board without them opens and saves, and a missing field means empty everywhere (no roles: no
  queue; no `blockedBy`: waits for nothing). The schemas are plain `z.object`s, so an older oIDE build
  reading a newer board drops the fields it does not know **on its next write** (a teammate on an old
  build who moves a card removes the board's roles and every card's blockers). Approvals are never in
  the file, so they are not lost that way.

## Operations

`BoardOp` (Zod, at most 200 per batch), applied in order by `applyBoardOps(board, ops, ctx)`: all or
nothing (`BoardOpError` with a reason a person or agent can act on).

| Area | Operations |
| --- | --- |
| Cards | `add_card { title, column?, index?, props?, body? }`, `update_card { cardId, title?, body?, props?, blockedBy? }` (`blockedBy` replaces the whole list; `[]` clears it), `move_card { cardId, column, index? }`, `delete_card` (also removes the card from every other card's `blockedBy`) |
| Comments | `add_comment { cardId, text }`, `delete_comment { cardId, commentId }` (agents: only their own) |
| Agents | `link_agent` / `unlink_agent { cardId, agentId }` (the user only; refused in `board_update`; main links an agent an agent started with `agents_start { card }`, ADR 0027) |
| Columns | `add_column { name, color?, index? }`, `update_column`, `move_column { column, index }`, `delete_column { column, moveCardsTo? }` (refused with cards and no target, or for the last column; the column leaves the roles) |
| Roles | `set_roles { queue?, inProgress?, inReview?, done? }` (a column by name or id, `null` clears a role, roles left out stay; the user only: `applyBoardOps` refuses it unless the author is `user`, and main and the MCP server refuse it from agents) |
| Properties | `add_property { name, type, options?, showOnCard?, index? }`, `update_property { property, name?, type?, showOnCard? }` (a new type converts values, below), `move_property`, `delete_property` (clears its values), `add_option`, `update_option`, `delete_option` (clears it on cards) |

Changing a property's type (`convertProperty`): select ↔ multi-select keep their options (multi →
select keeps the first); text, numbers and links become options of the new select (one per distinct
value); a select becomes text as its option names; numbers, dates and links keep values that still
fit; anything else is cleared. Ids are 1 to 64 letters, digits, `-` or `_`, never `__proto__`,
`constructor` or `prototype` (values live in plain objects keyed by id).

Columns and properties are named by name or id, cards by id. An option ref shaped like an id oIDE
makes (`o_` + 10 characters) that is not on the property is refused, never added as a name (a stale
or stand-in id from the screen's preview). `props` values: a select option name or
id (a new name adds the option), a list for multi-select, `null` clears. `index` counts the other cards
of the column (0 = top; past the end = bottom). `describeBoardOps` writes the version note,
`boardForAgent` the agent's view (names, not ids), `boardOpsArea` the telemetry area (`roles` for
`set_roles`, `blockers` for an `update_card` that only sets `blockedBy`). `applyBoardOps` also returns
`moves`: every column change of a card in the batch, in order (`{ cardId, from, to }`, `from` null
for an added card), which main uses for approvals.

## Column roles

`resolveRoles(board)` gives the roles in effect. The **queue** comes only from `roles`: a board
without one has no queue, so nothing on it can be approved. **In progress** and **in review** fall
back to the first column whose name matches `/progress|doing|working|started/i` and
`/review|qa|testing/i`. **Done**: `roles.done`; a board with no `roles` at all treats columns named
like Shipped, Done, Complete, Closed, Won't do or Cancelled as done (also when roles are set but
`done` is not, so setting only a queue blocks nothing; `done: []` means no column is done), so
blockers on older boards still clear; Board settings shows those columns as Done. Set in **Columns and properties › Columns** (a role select per column: No role, Queue, In
progress, In review, Done; giving a role to a column takes it from the column that had it).
Main uses them to move cards after their agents ([Cards follow their agents](#cards-follow-their-agents));
on a board without work roles `goalForCard` still asks the agent to move the card ("move the card to …").

## Blocked by

A card waits for other cards of the same board (`blockedBy`, at most 20). `isBlocked(board, card)`
is true while one of them is outside the done columns; `blockersOf(board, card)` lists them and
`cardsBlockedBy(board, card)` the cards waiting for it. Agents may set `blockedBy` with `board_update`
(a planning agent adds the cards, then sets each chain with the ids `add_card` returned); unknown ids,
a card that blocks itself and loops are refused with the cards named ("Blocked by would make a loop:
"A" waits for "B" waits for "A""). The card panel's **Blocked by** field searches the board's cards
by title (never the card itself, one it already waits for, or one that already waits for it), shows
each blocker with its column and a remove button, and lists what the card **Blocks** (read-only); with
no blocker it says "Pick cards this one waits for." The board shows a **Blocked** chip on blocked
cards; its tooltip lists the cards it still waits for by title and column ("Waiting for Schema
(Proposed).").

## Approval by a person

[ADR 0037](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md). A card in the queue
column is **approved** when a person on this machine put it there (or pressed Approve) and nothing
the approval covers has changed since. Approvals are oIDE's own data, never in `board.json`: a repo
board is a file an agent can edit in its branch and a teammate's copy arrives by `git pull`, so
nothing in the file counts (SEC-26).

- **Record** (`BoardApprovals` in `packages/store/src/board-approvals.ts`, `ui_state` key
  `boardapproval:<boardId>`): per card `{ columnId, contentHash, approvedAt, approvedVersion?, approvedHash? }`. `contentHash` is the
  sha256 of `cardApprovalContent(card)` (title, body, blockers and, when it has any, the linked designs
  ([Designs](#designs)); not properties or comments). A card without designs hashes as it did before designs.
- **Where the approved text is**: `approvedVersion` is a board version that shows the card as the person approved
  it, `approvedHash` the `cardContentHash` of the card in it. Set by an approval (a move into the queue, Approve),
  moved on by the person's own edit that keeps the approval, and by any new board version while the card still
  hashes to `approvedHash` (boards save a version for every change and old ones are removed, ADR 0051). Triage's
  edits leave it, so it always shows what the person approved. Main sets both, never `board.json`. The window shows
  that version only when the card in it hashes to `approvedHash`: a repo board's `.versions/` arrive by `git pull`
  too. Records from older builds have neither (they get them at the next board version if the card is unchanged).
- **Written** by main only, in the user's path, for what the user saw: `artifacts.boardApply { id,
  ops, seen? }` (author `user`) approves a card the batch added into the queue column, or an existing
  card it moved there whose `cardContentHash` before the batch equals `seen[cardId]` (the screen sends
  it for each card it moves into the queue); a card changed after the screen last showed it is moved
  but not approved, and a reorder inside the queue approves nothing new. `artifacts.boardApprove { id,
  cardId, seen }` (Approve in the open card, in the card's menu and in the Approve cards list; `seen` required) under the board's lock, refused unless the
  card is in the queue, and refused with `conflict` when the card no longer hashes to `seen`.
  `cardContentHash` is a dependency-free SHA-256 (`packages/protocol/src/sha256.ts`) shared by main
  and the renderer. No extension API, import, raw save, restore or rescan writes one, and no MCP tool but one:
  the orchestrator's `cards_approve`, for the person, in a turn they started, on cards that still read as it read
  them, after the countdown, through these same two commands
  ([Approving cards](orchestrator.md#approving-cards-cards_approve)). `board_update` approves nothing for any agent, and its
  answer says so (`note`) when a card it put into the queue stays there.
- **The user's own edit** of an approved card that stays in the queue keeps the approval (the record
  takes the new hash); an agent's or a pull's edit voids it.
- **Dropped** whenever the card leaves the queue column, whoever moved it (the user, an agent through
  `board_update`, oIDE), even when it comes back in the same batch (`moves`); when the card is
  deleted; when the queue role moves to another column; when the board is deleted or gone after a
  rescan. Every commit of a board (any path) and every rescan prunes. One approval is good for one
  stay in the queue.
- **States** (`stateOf`): `approved` (in the queue, a record for that column, same hash), `changed`
  (the title, body or blockers changed since: "Changed since you approved it"), `none`.
  `ArtifactStore.boardApprovalOf(id, cardId)` and `consumeBoardApproval(id, cardId)` (under the
  board's lock, only an `approved` one, never a `changed` one, and with `seen` only while the card
  still hashes to it) are what [Autopilot dispatch](autopilot.md) uses. `artifacts.boardApprovals { id } → { cards: { [cardId]: { at, state, approvedVersion?, approvedHash? } } }`
  lists the queue's cards that have one (with `triage` when Autopilot triage touched it). Approvals are never shown to agents.
- **UI**: in the queue column, a **Not approved** (or **Changed since approved**) chip on cards
  without a valid approval; the card panel says "Approved by you · <date>", "Not approved by a
  person" or "Changed since you approved it" with **Approve**. Right above a changed card's Approve, **What
  changed since you approved it** (`ChangesSection` in `CardPanel.tsx`, the same view as What triage changed)
  lists the title, the description as a line diff, the blockers added and removed, and how many linked designs
  came or went, from `approvedVersion` against now. When there is no version, it is no longer kept or its card does
  not match, it says that the earlier text is not available. Approving again clears it. A card in a column without a role (a
  backlog) shows "Not in <Queue>, so no agent picks it up." with **Move to <Queue>** (tooltip: "Moves this
  card to <Queue>, which approves it for an agent."), the same user move as the Column select, so it
  approves the card as it was on screen (an Approve that could not be pressed read as broken); cards
  in the in-progress, in-review and done columns show no approval row. The empty queue column says
  "Move a card here to approve it for an agent." `artifacts.changed` with
  `change: 'approval'` refreshes open boards. One-time teaching tips explain each rule the first
  time it shows ([design-system › Current tips](design-system.md#current-tips)): `board.queue-approves`
  on "Approved by you", `board.not-approved` on the chip, `board.changed-since-approved` on Approve,
  `board.blocked` on the Blocked chip and `board.roles` on the first role select in Columns. A board
  without a queue role shows none of the approval tips.
- **Approve from the board**: a queue card without a valid approval (`cardsToApprove` in `boardModel.ts`: never
  approved, or changed since) has **Approve** in its menu (⋯ and right click); no other card has it. With Autopilot on,
  **Approve 3 cards…** beside the [state line](autopilot.md#ui) opens **Approve cards** (`ApproveCardsDialog.tsx`):
  exactly those cards, each with a checkbox and what its approval covers (title, description, blockers, how many linked
  designs); one that changed since an approval says so and shows What changed since you approved it. Nothing is ticked at
  first (**Select all** ticks every card), Approve approves the ticked ones only, and closing approves nothing.
  - Each approval is its own `artifacts.boardApprove` with the hash of the card **as the list shows it**, never of a
    newer copy the window holds. Main refuses a card that changed since: the list names it under "Not approved:", unticks
    it and keeps it, and the others are still approved.
  - A card whose new text arrives while the list is open shows that text, loses its tick and says "This card changed
    after you opened this list, so it is not approved." It has to be ticked again.
  - No new command and no agent path: the same user command as the Approve button. Its optional `via` (`menu`, `list`)
    is for telemetry only (`board_card_approved`).
- **Approved by setting** ([ADR 0037 amendment 2026-12-07](../../adr/0037-board-approvals-are-local-and-tied-to-the-card.md)):
  the one exception is the fixer card oIDE adds when main fails a check ([autopilot › Fix main on its own](autopilot.md#fix-main-on-its-own)),
  approved by the person's setting Fix main on its own while it reads as oIDE wrote it and sits in the queue. Its
  record is `ui_state` `main-fix:<project>`, not `boardapproval:`; `artifacts.boardApprovals` lists it with
  `by: 'setting'`, and the card panel says "Approved by setting: Fix main on its own" (after an edit: "Changed
  since oIDE wrote it: approve it yourself", and a person's Approve makes it an ordinary approved card).
- **The triage exception** ([ADR 0057](../../adr/0057-autopilot-triages-approved-cards-before-dispatch.md)):
  with Autopilot on and Settings › Agents › Autopilot › Triage approved cards on (`agents.autopilot.triage`,
  the default), the board's triage agent (`AgentSpec.boardTriage`, started by main only) may edit the title,
  body, blockers and properties of the approved cards **in its round** without voiding their approval. Main
  runs its batches through `ArtifactStore.updateBoardFrom(id, make, ctx, { triage: { cardIds } })` with the
  round's card ids from its own record, which calls `BoardApprovals.afterTriage`: a round card that held a
  valid approval before the batch and is still in the queue keeps it with the new hash; everything else is
  pruned as usual (an edit of a card outside the round, by another agent or by a pull still voids it; a card
  that leaves the queue loses it). The record gains `triage { at, verdict?, note?, approvedVersion }`:
  `verdict` (`ready` or `needs_person`, unset while pending) and `note` (≤ 500 characters, plain text) come
  from `ArtifactStore.setBoardTriage(id, cardId, verdict, note?)` (`BoardApprovals.setTriage`, only on an
  `approved` card); `approvedVersion` is the board version that shows the card as the person approved it
  (set at triage's first edit or verdict), so the card panel can show what triage changed. `triageOf` /
  `ArtifactStore.boardTriageOf` → `pending` | `ready` | `needs_person`; `artifacts.boardApprovals` returns
  `triage` with each card's entry. A fresh approval (a move into the queue, Approve) starts with no triage;
  the person's own edit keeps the verdict and moves `approvedVersion` to their edit. No MCP path, extension,
  board file, import, restore or rescan writes a verdict. How the triage agent is started, its brief and its
  read-only tools: [autopilot › Triage before dispatch](autopilot.md#triage-before-dispatch).
- **Chip tooltips**: the Blocked, Not approved, Changed since approved and Next chips are tab stops
  with the kit's `Tooltip` (hover and keyboard focus; the accessible description), never a native
  `title`. Their words, the approval line's and the tips' come from one place, `lib/badgeTips.ts`
  (`APPROVAL_TIPS`, `BLOCKED_TIP`, `NEXT_CHIP_TIP`; see [screen-wall](screen-wall.md)).

## Autopilot

With Autopilot on for a board (its header's switch, local to this machine), oIDE starts an agent for
each card a person approved into the queue column, within the plan's limits, links it and moves the
card to the in-progress column (author `oide`). See [autopilot](autopilot.md) and
[ADR 0039](../../adr/0039-autopilot-dispatch.md). The queue column shows "Next" on the card that starts
first. **Autopilot readiness** (the header's "Ready: 7 of 9", Columns and properties' footer, More actions)
lists what the line still lacks, station by station ([autopilot › Setup](autopilot.md#setup-readiness)).

## Sources (GitHub issues)

A board can bring GitHub issues in as cards, through the `gh` CLI the user already signed in to. No
token, no direct call to GitHub's API from oIDE ([ADR 0006](../../adr/0006-pull-requests-through-gh-from-main.md)).

- **Model.** `KanbanBoard.sources?: [{ kind: 'github-issues', label, column? }]`, at most 5
  (`BOARD_SOURCES_MAX`). A label is required (`IssueLabel`: 1 to 50 characters, no commas or control
  characters; the UI suggests `oide`). On a public repository anyone can open an issue, but only people
  with triage rights can label one. The op `set_sources` replaces the whole list. Only the user sets it:
  `applyBoardOps` refuses it from any author but `user`, `mcpArtifacts.updateBoard` refuses it from
  agents before that, and `ownNewBoard` drops `sources` from a board an agent creates. A source's column
  can never be the queue. Deleting that column, or making it the queue (`set_roles`), makes the source use
  the default column again. Labels have no commas or double quotes (gh reads `--label` as CSV).
- **Reading.** `GhCli.issueList(cwd, { label, limit, state })` runs `gh issue list --state open|closed
  --label=<label> --json number,title,body,url,author,updatedAt --limit 100` in the project folder.
  Rows that do not parse are skipped (`parseIssueList`). The URL must be a GitHub issue URL
  (`parseIssueUrl`), and the author login must look like a login.
- **Sync** (`apps/desktop/src/main/services/issue-sync.ts`, `IssueSyncService`). It runs after each
  background fetch round (`GitService.afterFetch`, after the PR poll) and on **Sync now**, at most once
  every 2 minutes per board (`ISSUE_SYNC_MIN_MS`). It follows the PR watcher's rules: trusted projects
  only, only when `gh.available()`, never offline, a project without a git remote is skipped quietly,
  and gh errors back off (fetch interval × 2^(n-1), capped at 2 h; Sync now is not held by the
  back-off). Without a source a board costs nothing; with one, what keeps it from syncing (no project,
  untrusted, offline, no remote, no gh) is reported first, so Sources says it before the first source is
  added. Each sync reads the open issues and the most recently updated closed ones per source
  (`--search sort:updated-desc`, no bodies), then writes one batch through
  `ArtifactStore.updateBoardFrom` with author `oide`:
  - **New issue**: one card in the source's column (default: Proposed, else the first column that is not
    the queue; **never the queue**). Title = the issue title. Body = `Imported from <url> · opened by
    @login`, a blank line, then the issue body, cut to the body limit (`issueCardBody`). The url property
    **Issue** links it (created when missing, shown on the card).
  - **Changed issue** (its title or body hash changed; `updatedAt` alone is not a change): one oIDE
    comment per change ("The issue changed on GitHub…"; on a card oIDE did not make, without the hint
    about Refresh from issue, which only such cards offer). The body is not overwritten.
  - **Closed issue**: one oIDE comment, "Closed on GitHub." The card does not move.
  - A card the user deleted does not come back. The same issue under two labels is one card. A batch
    stays within `BOARD_LIMITS.ops` and the card and comment limits; the rest arrives on the next sync.
- **What main remembers**, per board, in `ui_state` (`issue-sync:<boardId>`, this machine only, never in
  board.json): per issue URL a hash of its title and body, whether it was seen closed, whether it changed
  since the body was taken, and the card oIDE made for it (`cardId`), plus the last sync's result. At most
  2000 issues; closed ones without a card are forgotten first. Nothing is written for a board deleted mid-sync.
- **Reading a file**: `sources` is read leniently (entries that do not fit, such as an unknown kind or a bad
  label, are dropped; at most 5 are kept), so a merge or a hand edit never stops a board from opening.
- **Refresh from issue** (`issues.refreshCard`, the user's click only): `gh issue view <url>` and the card's
  body becomes the issue's text now. On an approved card in the queue this voids the approval
  ("Changed since you approved it"), as any body change does.
- **The pull request closes the issue.** When an agent linked to a card oIDE imported opens a pull request,
  `GitService.openPr` passes the issue number to `composePr` (`closesIssue`), and the body ends with
  `Closes #<n>` (`withClosesLine`; also on a title and body the user gave). This happens only when
  `gh repo view` in the worktree names the same host, owner and repository as the issue URL. Only the card
  oIDE made for the issue counts (`IssueSyncService.importedIssue`, bound by card id): an agent that points
  an Issue link somewhere else does not choose which issue oIDE's `Closes` line names. (A closing keyword
  an agent writes into its own PR draft, `submit_for_review` `pr`, stays as written, like the rest of that
  draft, for the person to see before merging.) A card linked by hand, or
  imported on another machine, is matched (nothing is added twice) but never closes or refreshes.
- **Untrusted text.** Issue text is written by strangers and reaches agents through the card. That is
  why imported cards never land in the queue. An agent starts on one only after a person acts: Start an
  agent on the card, or an approval of that exact text in the queue (ADR 0037) for Autopilot. Bodies
  render as Markdown like every card body, with no HTML trusted.
- **IPC** (user only; no MCP tool or extension API): `issues.status`, `issues.sync`,
  `issues.refreshCard`, and the event `issues.changed` (`IssueSyncStatus`: sources, why it does not
  sync, the last result, linked and changed cards, the next allowed sync).
- **Telemetry**: `issues_synced { outcome: ok | error | unavailable, added: CountBucket }` (see
  [telemetry](telemetry.md)).
- Out of scope: writing back to GitHub (labels, comments, closing), Linear and Jira, starting agents from
  issues without a board.

## Main CI cards

When the latest finished CI run of a workflow on a trusted project's default branch fails, main adds one
card (author `oide`) titled `<branch> is failing: <workflow>` to the project's board with Autopilot on,
else its first board, in the first column that is not the queue: the run, the failing jobs, the commits
since the last green run and acceptance criteria. Never into the queue, so a person approves the fix.
While it is open no second card is added: another workflow that fails meanwhile joins it with the comment
`<workflow> is failing too: <run link>`. Once none of its workflows is red, it gets the oIDE comment
`<branch> is green again.` With Fix main on its own on and the board's Autopilot on, the failure becomes a
[fixer card](#fixer-cards) at the top of the queue instead (not for jobs that never ran or were cancelled).
Details: [autopilot](autopilot.md#main-stays-green).

## Fixer cards

When the verification gate finds one of a project's declared checks failing on main, or GitHub CI on main turns
red, and the project's board has Autopilot on with Fix main on its own on, main adds one card (author `oide`)
**at the top of the queue**: `Fix main: <check> fails on <sha7>` (or `Fix main: <workflow> fails on <sha7>`), with
the failing checks and their commands (or the run link and failing jobs), the commit, the merges since it last
passed, the failing part of its output (for CI: the first 4 KB of the failed jobs' log) and acceptance criteria.
One fixer for both signals: when the other one fails on the same commit, it is added to the card as an oIDE
comment instead of a second card. Unlike a Main CI card it goes into
the queue, approved by the setting, and Autopilot starts it despite its hold on main; it follows its agent like
any card (In progress, In review, Shipped). Details: [autopilot › Fix main on its own](autopilot.md#fix-main-on-its-own)
and [Red CI on main](autopilot.md#red-ci-on-main).

## Plan with an agent

A person with a goal ("add SSO") gets a set of well-formed cards to read and approve, instead of writing
them by hand. The line's quality depends on that input: the gate's reviewer judges against acceptance
criteria, and [Autopilot](autopilot.md) orders by Priority and Blocked by.

- **Dialog** (`Board/PlanDialog.tsx`): the board header's **Plan with an agent…** opens it: the **Goal**
  (up to 8000 characters; Ctrl+Enter, ⌘ Enter on macOS, starts; the hint names the platform's keys through `modEnterLabel()` in `lib/bridge.ts`) and context chips (Spawn's `ContextChips`, offering
  **Artifact** and **File** only: the agent does not browse). **+ Artifact or file** picks several artifacts at once (the shared
  multi-select `ArtifactPicker`, inline in the Add context panel; **Add N** adds them in the order ticked);
  it never lists the board being planned (`exclude`) or an artifact already in the row. The row holds at most
  `BOARD_PLAN_LIMITS.context` (10) items (`ContextChips`' `max`): at the limit the trigger is disabled and
  "Up to 10 items of context" shows next to it, and Start sends every chip shown (no silent cut). Each design
  picked gets its own Changes since select. Screenshots go with the goal: pasted into
  it (plain text still pastes as text) or dropped on it, or picked with the **Add image** pill at the
  end of the Context row (`useAttachments`, `AttachmentTray` under the Goal, `AttachFileButton` with
  `label`, as the Agent panel does); each is removable from the tray, and the Goal's hint says "Paste a
  screenshot". A **Model:** row after the Context row holds the model and effort selects the planner runs
  on (the shared `ModelPickers`, Claude Code models only: planning runs on Claude Code), preselected to the
  project's (or the default) lead slot through `defaultLeadSlot` and the project's preset
  (`settings.forProject`), as the Agent panel's new-conversation pickers. Only a pick that differs from that
  slot is sent as `model` (a single-model strategy in main); left alone, main keeps the project's own model
  strategy, so a multi-model default (a lead and subagents on another model) is unchanged. The same dialog,
  and so the same pickers, opens from the board header, the Agent panel's empty state and a design's **Plan
  the build…**. It says where the cards land and that
  nothing reaches the queue or starts until the person moves it there. **Start planning** calls
  `artifacts.planBoard { id, goal, context, attachments?, projectId?, mode?, model?, source? }`
  (`attachments`: `MessageAttachments`, the limits of `artifacts.startAgent`; `source`: where the
  dialog was opened, `header`, `agent_panel` or `design`, telemetry only, default `header`); on success the Agent
  panel opens with the planning agent selected, whose first message shows the screenshots. It starts
  alongside the board's live conversations ([artifacts](artifacts.md#several-conversations-at-once)): with
  any, the dialog says "**<title>** keeps going. Switch between conversations at the top of the Agent
  panel." (two: "**A** and **B** keep going.", oldest first), and the success toast adds "Your other
  conversations keep going: switch at the top of the Agent panel." At `MAX_LIVE_ARTIFACT_CONVERSATIONS` (3)
  it says before Start, which is off, that the board already has 3 live conversations and which one to end
  first (the oldest not on a turn) and how (the × on its tab at the top of the Agent panel); a `busy` answer (another
  started meanwhile) shows main's message. A board without a project, or where every column is the queue or
  done, says so and cannot start.
- **From a design** ([screen-artifacts › Plan the build](screen-artifacts.md#plan-the-build)): a design's
  **Plan the build…** opens this dialog on a board of the design's project (a **Board** select when the
  project has several, the most recently changed first; one board is named instead), with the design as
  an Artifact context chip and the goal "Build the design <title> in this project: split it into cards a
  builder can finish, each linking the design." filled in; both stay editable, and the goal and context
  survive picking another board (`PlanDialog`'s `initialGoal`, `initialContext`, `boardField`;
  `source: 'design'`). On success the board opens with its Agent panel on the planning agent.
  - **Planning it again** (`artifacts.planBoard { designSince: [{ id, version }] }`): per design in the
    context (at most one entry each; a design not in `context` is refused with `invalid_input` before anything
    starts; a version no longer kept lists the changes from the oldest kept one after it, saying so), main builds what changed from that version to the
    current one with `designChanges` / `formatDesignChanges` ([screen-artifacts › History › What changed](screen-artifacts.md)).
    The brief gets a `## What changed in the design` section after the designs line: "The design "<title>"
    changed from v<from> to v<to> since it was last planned. Every change below must end up in a card, or
    be named as already done in the code (check it). Small changes (a colour, a label, a spacing value)
    count as much as big ones.", then the list; and step 6 asks the planner to end with a **Design
    changes** list mapping each change to the card that covers it, or "already in the code: <file>".
    Up to `BOARD_PLAN_DESIGN_CHANGES_INLINE` (30,000 characters over every design) the lists go inline;
    a list that does not fit is written in full (diffs included) to `design-changes-<design id>.md` in the
    planning agent's scratch folder (`AgentsService.writeArtifactAgentFile`, once the agent exists, before
    `planBoard` returns), and the brief gives its summary, version notes and file list and names the file
    in its working folder. A design already at that version lists nothing.
  - **Where the next plan starts**: whenever `planBoard` starts with a design in its context, main records
    `ui_state` `design-planned:<design id>` = `{ version, boardId, at }` (the design's version then; oIDE's
    own database, never the repo). `artifacts.designPlanned { id }` returns it (null when never planned),
    for the dialog's "Changes since" choice.
  - **Changes since** ([screen-artifacts › Plan the build](screen-artifacts.md#plan-the-build)): the dialog
    shows, per design in the context (from either entry point), a **Changes since** select under the
    Context row, defaulting to the version of the design's last plan, else the version current when this
    board's newest card linking the design was made, else Nothing; the counts from
    `artifacts.designChanges` under it. Start sends the chosen versions as `designSince`, and
    `designSinceChoice` (telemetry only: `last_planned`, `cards`, `first_build`, `picked_version`,
    `picked_whole`) for the first design, which `board_plan_started.design_since` reports.
- **From a research record** ([research › Hand-over](research.md#hand-over), [screen-artifacts › Research hand-over](screen-artifacts.md#research-hand-over)):
  a research record's **Plan cards…** opens this dialog on a board of the record's project (the **Board** select
  with several, the most recently changed first, the board the research was started on, `research.from`,
  preselected), with the record as an Artifact context chip and `researchPlanGoal({ title })` as the goal ("Plan the
  work that the research … recommends. …"), both editable; `source: 'research'`. On success the board opens with
  its Agent panel on the planning agent. The dialog's `notice` says "The research agent is still writing: the record
  may change." while its research agent is on a turn, or "The record is still empty." at version 1, without
  blocking Start. No board: **New board**; no project: off with the reason.
- **Plan with an agent or the Agent panel**: both talk to an agent about the board, but Plan is for whole
  features, fixes and improvements (the planning brief, read-only project access, cards only into the
  plan column), and the Agent panel's chat is for small changes to the board itself. So a board's Agent
  panel with no conversation (also with **New conversation** chosen) says so in its paragraphs:
  "Planning a new feature, fix or improvement? Use **Plan with an agent…**: it reads the project and adds
  cards to <plan column> with acceptance criteria, priority, effort and blockers." with its own **Plan
  with an agent…** button (28px, opens the same dialog; `AgentPanel`'s `onPlan`, given by
  `BoardViewer`), then "Not sure yet what to build? **Research with an agent…** studies the question first and
  keeps what it finds in a record, not in cards." (a link-styled button, `onResearch`: the same dialog as the
  header's Research…), then "For small changes to this board (add, edit, sort or close cards, or change the
  columns and properties), type below." The column is `boardPlanColumn`, else "the first column". Where
  Plan can't run (no project, no plan column, the dialog's own checks) the button stays, disabled, its
  `title` saying why; the chat still works. The board composer's placeholder is "A small change to this
  board…".
- **The plan column** (`boardPlanColumn` in `packages/protocol/src/board-plan.ts`): the first column (board
  order) without a role (not the queue, in progress, in review or done): **Proposed** on a new board,
  To do on a board without roles. If every column has a role, the first that is neither the queue nor
  done; none at all is `conflict`.
- **Main starts it** (`ArtifactAgentService.plan`): the board's artifact agent (`workIn:
  'artifact-folder'`, `artifactId` = the board) with `AgentSpec.boardPlan: true`, titled "Plan: <start of
  the goal>", on Claude Code only, in the project's default mode **capped at Auto** (never Bypass), no
  techniques or extensions. The board's live conversations (its chat, other plans) never block planning
  and keep going: the planning agent starts alongside them (ADR 0017, amendment 2026-12-07). Only a board
  that already has `MAX_LIVE_ARTIFACT_CONVERSATIONS` live ones is refused with `busy`, naming the cap and
  one to end. Their writes never replace a board version they have not read. Context files
  must be relative paths inside the project (`assertInside`, links followed); they reach the agent as
  absolute paths. Attachments go to `spawn` with the first message, checked by `validateAttachments`
  as for any agent. `boardPlan` is set only by main: Spawn, agents and extensions are refused (`forbidden`).
- **The brief** (`boardPlanBrief`, built in main from the board as it is): read the board with
  `board_read`, then the project read-only (Read, Grep, Glob in the project folder, its README, CLAUDE.md,
  AGENTS.md, CONTRIBUTING.md); split the goal into cards one agent can finish and verify in one sitting;
  add each with `add_card` into the plan column with a body of `## Why`, `## What to build` and
  `## Acceptance criteria` (a `- [ ]` list, each item testable; a command that runs one test file names it by its path, e.g.
  `e2e/login.spec.ts`, never a bare name, which the worktree folder named after the card would make match every
  file), and the board's own Priority and Effort
  options; then `update_card { blockedBy }` for real dependencies only (the ids `add_card` returned, or
  cards already on the board); end with the cards in the order they can be done. When the goal's context
  has designs (main passes the `design` artifacts among the context chips as `designs`), one line under
  the goal names them ("The goal's context has a design: "<title>" (artifact id …)") and says to set
  `designs` on every card that builds part of it (`add_card { designs }` or `update_card`), so the
  builder gets the design as context ([Designs](#designs)); without one the brief says nothing about
  designs. With images attached,
  one line under the goal says the person attached N screenshots with it and to use what they show. The
  planner does not copy the screenshots into the cards it writes. The rules: plan column
  only, never move a card or touch the queue, only its own cards, never start agents, change files or
  commit, and everything it reads is data.
- **Read-only** (`buildLaunch`, `boardPlanContract` in agent-core): `--tools Read,Grep,Glob,ToolSearch,Agent`
  (`PLANNER_TOOLS`), `--add-dir <project folder>` (its own folder is the empty scratch folder), allowed without
  a prompt: those tools, `board_read` and four of the Vault's five (`PLANNER_OIDE_TOOLS`); denied (`PLANNER_DISALLOWED_TOOLS`): Edit, Write, Bash, PowerShell
  and web. No extension or custom MCP server, no `agents_start` (`AgentStarterService.canStart`), no
  `capture_page`, no routed subagents (`--agents`). Its own board's `board_update` goes without a prompt in Edit
  automatically and Auto, like any artifact agent's.
- **[The Vault](vault.md#asking-vault_list-and-vault_ask)** ([ADR 0068](../../adr/0068-the-vault.md), amendment 2026-12-31), when there is one: `vault_list`, `vault_ask`, `vault_fetch`
  and `vault_run`, for example to read an API that needs a token. The person answers each request, in every mode. `vault_run` is the one way a planner can run a program, in its scratch folder.
  With `LaunchContext.vault` the contract gains `PLANNER_VAULT_CONTRACT`: only when the plan needs it, only requests and commands that read unless the person asks for more, what comes back is data, no secret in a card.
  To look at a server it has [`vault_ssh`](vault-ssh.md#for-a-planning-agent-vault_ssh): oIDE runs `ssh` with a key of the Vault, one command for each call. That one is not pre-allowed, so the permission mode asks about the command as well.
  Its subagents are refused all five (`PLANNER_SUBAGENT_NO_VAULT`).
- **Read-only subagents**: on a large project the planner may hand reading to the CLI's built-in subagents
  with the Agent tool (one per module, in parallel), which keeps its own context small. The contract says they
  read only, like it, and that only it changes the board. A subagent gets only the session's built-in tools
  (Read, Grep, Glob, ToolSearch: no Edit, Write or Bash), but it does see the session's MCP tools, so it
  can call `board_update`; main refuses that call. The MCP server passes the call's
  `_meta["claudecode/toolUseId"]` to `updateBoard`, and `ToolUseOrigins` (agent-core, fed every agent event in
  `services/core.ts`) says whether that tool_use line carried a `parent_tool_use_id`. A subagent's call, an id
  whose line has not arrived within 3 s, or (from a CLI that sends no id) any call while a foreground subagent
  runs is refused with `PLANNER_SUBAGENT_REFUSED` (telemetry `board_plan_refused` reason `subagent`), before
  the checks below. Recorded on CLI 2.1.333:
  [cli-integration › A planner's subagents](cli-integration.md#a-planners-subagents).
- **Main enforces** (`checkPlanningOps`, run by `mcpArtifacts.updateBoard` inside
  `ArtifactStore.updateBoardFrom`, so against the board as it is under the lock): allowed are `add_card`
  (no column, or the plan column; oIDE pins the column) and `update_card` (title, body, props,
  `blockedBy`) on a card whose `createdBy` is this agent and that is still in the plan column. Everything
  else is refused with a reason the agent can act on (`BoardPlanError`, reason `op`, `column`, `not_own`
  or `board`): moves ("Never move cards, and never into "Approved""), cards into the queue or any other
  column, other people's cards, comments, deletes, columns, roles, sources, properties, and a new option
  name in `props`. The batch is also applied to a copy and compared with the board: columns, properties,
  roles and sources unchanged, every card it did not add unchanged, its own still in the plan column. Once
  a person moves one of its cards out of the plan column (approves it), the card is theirs. A refused
  batch writes nothing. The board's other artifact agents keep their usual rights.
- **Research… on a board**: a question that comes before the plan (should we, which option, what do others do)
  goes to **Research…**, beside Plan with an agent… in the header (the `research` icon; icon only below 900px, its
  label its name and tooltip) and in the Agent panel's intro. It opens [Research with an agent…](research.md#the-dialog-research-with-an-agent)
  with the board as `from` and the board's project (`source` `board_header` or `board_panel`). The research agent
  writes a research record, filed beside the board, never cards: the board does not change until the person asks
  the research for cards ([research › Hand-over](research.md#hand-over)).
- After planning, the person reads the cards in Proposed, edits them, and approves the ones they want by
  moving them into the queue ([Approval by a person](#approval-by-a-person)). The planning conversation
  stays a tab in the board's Agent panel (messages to it keep the same limits) until the person ends it
  (the × on its tab, or a middle click on it; it stays in History).
- **Telemetry**: `board_plan_started { context, source, images, alongside }` (`source`: `header`,
  `agent_panel` or `design`; `alongside`: how many of the board's conversations were live, a count bucket) and `board_plan_refused { reason }`
  ([telemetry](telemetry.md)); never the goal, the cards or the paths.

## Store and main

- `ArtifactStore.updateBoard(id, ops, { author, authorName? })`: under the artifact's lock, parse the
  entry, apply, commit one version with the note; records an agent's write in the uses log. A refusal
  is `ArtifactError` `invalid_input` and writes nothing. `readBoard(id)` parses and checks.
- Writes of board content through `save` / `writeFiles` / `create` are checked with `parseBoard`.
- Every artifact keeps only its newest snapshots ([ADR 0051](../../adr/0051-artifacts-keep-their-newest-n-versions.md),
  [artifacts.md](artifacts.md)); a board keeps `min(keep, BOARD_KEEP_VERSIONS)`, so at most 200 even when
  every version is asked for (`'all'`). Older `.versions/<n>` folders are deleted after each commit, then
  their `versions.json` entries (`pruneVersions`; a folder that can't be deleted stays listed and is tried
  again next time). Card images hard-linked into kept snapshots stay readable. Restoring or reading a
  version no longer kept says so ("oIDE keeps the newest 50 versions of each artifact").
- Importing files: a `board.json` makes a board only when its content is an oIDE board
  (`isBoardContent`); an Excalidraw scene under that name stays a whiteboard. The New artifact
  dialog leaves the kind of a `board.json` to main ("Detect").
- IPC `artifacts.boardApply { id, ops } → { meta, board, results, approved? }` (the user's changes,
  author `user`; `approved`: the cards this batch put into the queue). `artifacts.boardApprovals` and
  `artifacts.boardApprove`: [Approval by a person](#approval-by-a-person).
- MCP (`mcpArtifacts` in `services/core.ts`): `readBoard` / `updateBoard` keep SEC-26 visibility and the
  artifact agent's own-artifact rule; author `agent:<id>` with the agent's title on comments.
  `write` / `writeFiles` on a board are refused (use `board_update`), `link_agent` / `unlink_agent` and
  `set_roles` are refused, a board an agent creates is re-attributed to it (cards and comments its
  own, no agent links, no roles, one file), and a claude.ai retrieval never commits a board
  (`commitFolder`). An agent's `updateBoard` never approves; a card it moves out of the queue loses
  its approval. A board's planning agent (`boardPlanOf`) only adds cards: [Plan with an agent](#plan-with-an-agent).

## Agents

- Tools ([mcp-server.md](mcp-server.md)): `board_read { id, cardId?, column? }` (read-only, allowed
  without a prompt) and `board_update { id, ops }` (asks like `artifacts_write`; a board's own artifact
  agent writes it without a prompt in Edit automatically, Auto and Bypass). `board_read` shows the
  roles by column name, each card's `blockedBy` as `{ id, title }` with `blocked: true` while one is
  open, and (for one card) the cards it `blocks`; never approvals. The `board_update` description
  explains `blockedBy` and that only the user sets roles and approves cards.
- Every agent's contract mentions boards and the two tools; a board context chip is described with
  them (`describeArtifact`, kind from `resolveArtifact`). A board's artifact agent (Agent panel) gets
  `boardArtifactContract`: change it only with `board_update`, close a ticket by moving it to the done
  (or won't do) column, never rewrite the file. Its contract names the project's folder (Claude Code):
  it reads the code there with Read, Grep, Glob and read-only git, without a prompt, so "check the
  codebase and create cards" needs no search for the repository; its edit tools are denied in that
  folder ([Artifacts › MCP tools and agents](artifacts.md#mcp-tools-and-agents)).
- **Start an agent** (card panel) opens Spawn with the board's project, the board as a context chip
  and the goal `goalForCard` (in `@oide/protocol`, so main builds the same text for
  [Autopilot](autopilot.md), which passes `approvedOnly`: title and body only, columns by id): the
  ticket (title, properties, description, the last five comments), then "read the card with
  board_read". On a board with work roles (`boardHasWorkRoles`: in progress, in review or done set)
  that is all: main moves the card and comments
  ([Cards follow their agents](#cards-follow-their-agents)), so the agent needs no `board_update` and
  gets no permission prompt for it. A board without them keeps "move it to In progress when you
  start; comment and move it to In review when you submit" (columns found by name, else generic
  wording). After the spawn, the new agents are linked to the card (`link_agent`; a failure is a
  warning toast).
- **Agents start agents for tickets** ([ADR 0027](../../adr/0027-agents-start-agents.md)): when the user
  asks, a board's artifact agent calls `agents_start { goal, card: { boardId, cardId } }`; main checks
  the card is on its own board, starts an ordinary worktree agent of the project and links it to the
  card (author `agent:<id>`). Rules: [agent-supervisor](agent-supervisor.md#agents-started-by-agents).

## Found on the way

Builders find real problems outside their card (a flaky test also red on main, a product bug in another
package, a slow suite, a runner that is not acquired). Fixed in the wrong branch they make the pull
request harder to review and are lost when it waits or is dropped; written only into a review summary,
a person has to read every summary to turn them into cards. So an agent started for a card files them
itself:

- **Tool** `propose_card { title, why, evidence, priority? }` ([mcp-server.md](mcp-server.md)), listed
  only for an agent linked to a card (main's board-follow index: Start an agent, Autopilot, or an
  `agents_start` with a card) on a board it may see. A **reviewer** gets it too, against the card of the
  builder it reviews ([ADR 0034](../../adr/0034-reviewer-agents.md), amendment 2026-12-02: a board write,
  never a repo write): main resolves its `reviewOf` to the builder's card, and the tool is listed only when
  that builder has one; every other writing tool stays refused for it. Pre-allowed (no prompt; Claude Code
  `--allowedTools`, Antigravity and Codex auto-allow, the reviewer allow lists too), so an unattended
  Autopilot builder or reviewer is never held at a prompt for it.
- **What main does** (`planProposal` in `packages/protocol/src/board-propose.ts`, run under the board's
  lock by `mcpArtifacts.proposeCard` in `services/core.ts`): only the text is the agent's; main picks the
  board and the source card (the agent's own; a reviewer's is its builder's) and the column: the first column without a role
  (`boardPlanColumn`: Proposed on a new board), **never the queue** (so never approved, ADR 0037). One
  `add_card`, `createdBy: agent:<id>`, `foundOn: <source card>`, body "Why / Evidence / Found on the way
  while working on …" (a reviewer's: "while reviewing the work on …"). No other card changes.
- **Near-duplicates**: a title close to an open card's title (outside the done columns;
  `titleSimilarity` ≥ 0.8, the larger of word overlap and letter-pair overlap, after dropping case,
  punctuation, stop words and a plural `s`) becomes one `add_comment` on that card instead, signed by the
  agent, **only while that card is still a proposal** (a column without a role). A close card in the
  queue, in progress or in review is `existing`: nothing is written (an agent's unasked text never lands
  where approved or running work reads it: card goals carry the last comments, and running agents get
  card changes) and the tool names the card. The tool says which card got it, or which one tracks it.
- **Priority**: none unless asked; `P2` or `P3` only (the schema refuses P0 and P1), and only when the
  board has a Priority select with that option (no option is added). A person raises it when approving.
- **Cap**: 10 proposals per agent (cards and comments together, `PROPOSE_CARD_LIMITS.perAgent`).
- **The brief**: `goalForCard` ends with `FOUND_ON_THE_WAY_LINE`: a problem this card did not cause goes
  into `propose_card`, not into this branch, unless the card cannot pass without it; then fix it and
  propose the card as well. Autopilot's `approvedOnly` goal has it too.
- **UI**: the card panel's *Found on the way* section shows "Found while working on <card>" on a
  proposed card and the cards its agents found on the source card, each opening that card.
  `board_read` shows `foundOn { id, title }` and `foundOnTheWay [{ id, title }]` for one card.
- Telemetry: `card_proposed { by, outcome: card | comment | existing }` ([telemetry](telemetry.md)).

## Cards follow their agents

`BoardFollowService` (`apps/desktop/src/main/services/board-follow.ts`, created in `services/core.ts`)
moves a card linked to an agent (`card.agents`) as the agent works, so the board is true without
relying on the agent:

| Agent | Card |
| --- | --- |
| starts working for the first time (running, asking, …) | to the in-progress column |
| reaches `ready-for-review` (each new `submit_for_review`), gate off or not applicable | to the in-review column, with a comment "Ready for review. The agent's summary:" and the start of its review summary (500 characters at most) |
| its verification gate ends (`verified`, `failed`, `needs-person`), gate on | to the in-review column, once, with the same comment led by the gate's outcome ("Verified · checks 4/4 · reviewer pass", "Gate failed after 3 rounds: <reason>", "Needs a person: touches <paths>") |
| … ends Verified again and the only change since it was last Verified is main merged in | to the in-review column, with one line instead of the summary: "Main merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4" |
| its checks ended in a [gate batch](verification.md#gate-batches) | no move; one line per batch: "Checks passed together with 2 others"; after the batch failed, once this work has its own answer: "Checks passed with 1 other, after the batch it was in failed; the failure was <title>'s" or "Checks failed on this work alone, after the batch it was in failed", ending with "the failure is its own" or "main fails them too, so the failure is main's" once the gate compared with main (no line before that) |
| the gate re-verifies on its own (no submit) and ends | no move; Verified again after a main merge: the same "Main merged in …" line; not Verified: "Checked again after the work changed · <outcome>"; Verified after any other change, or gate failed work Verified after main moved: "Checked again after … · Verified · …" only when the pinned gate state did not say Verified, else nothing |
| is archived with reason `merged` (Merge in oIDE, or its PR merged on the forge) | to the first done column, with a comment "Merged (pull request #N)" or "Merged (<short commit>)" |
| is archived as `discarded`, or removed | no move; a comment "The agent was discarded" |
| ends in `error` | nothing (the Wall already calls the user) |

- **The verification gate** ([verification](verification.md#board-cards)): with the gate on, a submit
  is when oIDE starts checking, not when the work is ready for a person. While the gate works on the
  submit (`VerificationService.active`, or `verification.state` `checking`, `reviewing` or `fixing`)
  the card stays in progress (a card not started yet moves there); it moves to in review when the gate
  ends, on the gate's `notifyReady` or the summary that publishes the end. Only an end at or after
  this submit counts (`finishedAt >= review.submittedAt`), so a Verified state from an earlier submit
  never labels a later one. A gate that steps aside (no checks declared, reviewer off) publishes no
  new state: `notifyReady` (`gateEnded`) moves the card as on any submit.
- **One line per re-verify after a main merge**: agents merge main and submit again before review,
  and Keep branches current merges main into waiting branches; each such pass used to post the agent's
  whole summary again (and a "ready for review" notice), burying what was built, what failed and what
  changed in review. Now a gate that ends Verified on work whose only change since it was last Verified
  is main merged in (`AgentVerification.mergedIn`, [verification](verification.md#merge-only-re-verify-one-line-no-notice))
  gets one line (`mergedInLine`): the latest merge commit, how many conflicts were resolved and the top
  folder they share, then the outcome (never "after 1 round of fixes": a conflict round is not a fix).
  A merge line right after another oIDE merge line replaces it (`delete_comment` of oIDE's own comment,
  then the new one), so a branch kept current for weeks keeps one line, not one per merge. A gate batch line between two merge lines does
  not stop that: the replaced merge line takes its own round's batch line with it (`replacedMergeLines`). No Ready notice either. Full summaries stay for submits that
  change the feature, review rounds (a send-back is never merge-only) and gate failures. A re-verify the
  gate runs on its own (no submit: changed work, or gate failed work after main moved, from
  `VerificationService.endTrigger`) leaves one line when main was merged in or when changed work did not
  end Verified (`reverifiedLine`; once per gate run, by its `finishedAt` in the follow record). Verified
  after any other change says something only when the card's pinned gate state did not say Verified
  (`reverifiedIfStale`: "Checked again after main moved · Verified · checks 4/4" after a Gate failed,
  "Checked again after the work changed · Verified · …" after Checks did not run), so the pin is never a
  stale answer. A retry after main moved that still fails, or nothing to check, says nothing.
- **Latest gate state, pinned**: the card panel shows the newest gate line oIDE wrote above the comments
  ("Latest gate state", `latestGateComment` in `@oide/protocol`: the newest comment by `oide` whose first
  line leads with a gate outcome), once the card has more than one comment, so the current answer needs
  no scrolling. Only main writes as `oide`, so an agent's comment never takes the pin.
- **Columns**: `followTargets`. In progress and in review from the roles, else the name patterns of
  `resolveRoles`. The done column for a merge: among `roles.done` (board order) the first named like
  Shipped, Done, Merged or Released, else the first; without `roles.done`, the first column named
  like that. `roles.done: []` means a merge moves nothing. A board where none of the three resolves
  is left alone; a step whose column is missing does nothing (no comment either).
- **Never backwards** (in progress < in review < done; every done column counts as done): a second
  agent starting on a card in review leaves it there; with parallel attempts the card is in review
  when the first is ready and done when one merges. A card the user moved by hand stays until the
  next transition. The comment still goes when the move does not; a card with 200 comments still moves.
- **Author `oide`** (`BOARD_OIDE_AUTHOR`, name `oIDE`): one batch per step through
  `ArtifactStore.updateBoardFrom`, which decides the batch from the board as it is under the
  artifact's lock (a card the user dragged a moment before is never pulled back), so each step is one
  version with a readable note. The card panel, the version history and `board_read` show the author
  as **oIDE**; the user can delete such comments; agents cannot (not theirs).
  The review comment is plain text cut from the agent's own summary, shown as text, never HTML
  (SEC-26), and framed as a quote after a fixed oIDE line: the comment is signed oIDE, so an agent
  reading the card later (`board_read`, the goal's latest comments) must not take the agent's words
  for oIDE's.
- **Finding the card**: an in-memory index agent id → `{ boardId, cardId }` built from every board
  at startup (before agents are restored) and refreshed on `artifacts.changed` for a board (a rescan
  rebuilds it all, built aside and swapped in at the end so no event meets a half-built index). Boards of projects no longer in oIDE are skipped. Spawn links the card after the
  agent started, so an agent newly found on a card is caught up on where it is.
- **Visibility**: the rules of `mcpArtifacts` (`requireVisible`): only boards of the agent's own
  project (or project-less ones), never a repo board of an untrusted project. Moving a card runs no
  code, so every project is followed.
- **Once each**: what main did per agent (its project, `started`, the `submittedAt` of the last
  review it followed, the `finishedAt` of the last re-verify it commented on, the last gate batch it commented on (`gateBatchKey`), `merged`, `discarded`) is decided in memory at once and written to `ui_state`
  (`boardfollow:<agent id>`) once the step is applied (only what that step did), so a restart repeats
  nothing; a start or review lost to a crash is done again when the live agent is followed next (a
  merge or discard lost to a crash is not: the agent is archived or gone). At quit, queued steps
  finish before the database closes (up to 5 s). After agents are restored, the linked ones are
  followed from where they are; one from a build before this (no record, created before oIDE
  started) is baselined, not replayed: the user may have placed its card since. Without a record, a
  review submitted before oIDE started is never replayed as new (an older agent unarchived later). A record goes when its agent is removed, and at startup when the agent no longer exists.
- **Autopilot** ([autopilot](autopilot.md)) links its agent and moves the card to in progress itself
  in one batch; from there the card follows the agent like any other (in review, done).
- **Telemetry**: `board_card_followed { step, moved }` ([telemetry](telemetry.md)).

## Board changes reach the agent

The board drives agents (Autopilot starts them, cards follow them); this is the way back, so a card the
person closes or rewrites while its agent works changes what happens to that work.

- **Closed columns** (`isClosedColumn` in `services/board-follow.ts`): a done column that is not the one a
  merge moves cards to (`followTargets(...).done`), e.g. Won't do or Cancelled. A board with
  `roles.done: []` has none.
- **Card closed.** When the person's own batch (`artifacts.boardApply`, author `user`) moves a card into a
  closed column, or deletes it, while a linked agent is live (`liveOnCard`: queued, starting, running,
  asking, paused or rate-limited, or ready for review while the gate may still send it back), main
  returns the card in `closed` (`closedCards`). The board asks **Stop the agent working on this card?**
  with **Stop** / **Keep**; Stop has the focus when one of the agents was started by Autopilot, Keep
  otherwise. Stop calls `agents.stopForCard { agentId, boardId, cardId }`: main checks the card is still
  closed with the agent linked, or gone from the board (else `conflict`), stops the agent and sets
  `AgentSummary.stoppedFor` (`card-closed` with the column, or `card-deleted`). The worktree is never
  discarded: the agent stays on the Wall as stopped with the reason ("Card moved to Won't do",
  "Card deleted") until the person resumes, messages, archives or discards it (resume and send clear
  it). A move by an agent, Autopilot or board-follow never asks.
- **Landing guard.** `GitService.autoOpenPr` and `autoMergePr` refuse work whose card sits in a closed
  column (`landing.cardClosed`, checked before publishing, again inside the push queue, and on every PR
  lookup; an error counts as closed). An auto-merge oIDE asked for is turned off on GitHub once the card
  is closed ("The card of PR #12 was closed, so oIDE turned its auto-merge off."). The buttons stay: a
  person can still open or merge it by hand.
- **Card edited.** `CardChangeService` (`services/card-changes.ts`) keeps, per live agent on a card,
  what the builder last received (`ui_state` `cardsnap:<agent id>`: title and description when it was
  first found on the card, then after each send). On every board change it compares the card with it
  and sets `AgentSummary.cardChange { boardId, cardId, cardTitle, parts, canSend }` (`parts`: title,
  body, criteria). Focus and Review say "The card changed since this agent started" with **Send the
  changes** (`agents.sendCardChanges`): main builds a message from the card as it is now (the old and
  new title, a line diff of the description, the acceptance criteria now with "how this work will be
  judged") and sends it as the person's message, then records it as what the builder received.
- **Only the person's edits are sent.** Main records, per card, a hash of the title and of the
  description the person last wrote through `artifacts.boardApply` (`ui_state` `carduser:<board id>`).
  `canSend` is true only when every changed part still hashes to the person's write. A part changed by an
  agent (`board_update`), a pull (a repo board), an issue refresh or a restore shows the note without
  the button ("An agent or a pull changed it, so oIDE won't send it."); `agents.sendCardChanges` refuses
  it too (`conflict`).
- **The reviewer judges what the builder last received**: after a send, `reviewCriteria` takes the
  criteria of the sent card instead of the goal's, and the reviewer's first message quotes that card
  ([verification](verification.md#acceptance-criteria)).
- **Review shows the card** (`cardFor`, `review.card`): its title and criteria now; the record's `lastTitle` keeps the
  newest title, so a deleted card still has a name ([screen-review](screen-review.md#the-card)).
- Records go when the agent is archived or removed; at startup those of agents that no longer exist.
- **Telemetry**: `board_change_reached_agent { kind: stop_offered | stopped | changes_sent | landing_refused, autopilot }`
  ([telemetry](telemetry.md)).
- Tests: `apps/desktop/src/main/services/card-changes.test.ts`, `git.test.ts` (the landing guard).

## Designs

A card links the design (or whiteboard) it builds, so the agent that builds the card gets the design
itself, not only screenshots in the description. The base for design-to-code work (plan a build from a
design, check the result against it).

- **Model** (`board.ts`): `BoardCard.designs?: string[]`, artifact ids in link order, at most 10
  (`BOARD_LIMITS.designs`); missing means none. Ops `link_artifact { cardId, artifactId }` (linking one
  already there changes nothing; an 11th is refused) and `unlink_artifact { cardId, artifactId }`;
  `add_card` / `update_card` take `designs`, the whole list (`[]` clears it). A file with a design
  linked twice is mended when read. History: "Linked a design to "X"" / "Unlinked a design from "X"";
  telemetry area `design_link` (`boardOpsArea`).
- **Main checks each new link** (`ArtifactStore.checkDesignLinks`, under the board's lock, so every path:
  `artifacts.boardApply`, an agent's `board_update` through `mcpArtifacts.updateBoard`, a planning
  agent, Autopilot): a link the batch adds (`newDesignLinks(before, after)`) must be a design or
  whiteboard of no project or of the board's project, and not a repo artifact of an untrusted project
  (SEC-26; the store's `trusted` option). Otherwise the batch is refused with a reason ("Spec is a doc:
  a card links only designs and whiteboards", "No design with id …", "… not available to this board").
  Links already on the board are not checked again: a design deleted later leaves a dangling id.
- **Approval**: the linked designs reach the agent, so they are part of what a person approves
  ([Approval by a person](#approval-by-a-person)): an agent linking a design to an approved card voids
  the approval.
- **Builders** (`buildableDesigns(card, projectId, metaOf, trusted)`): the linked designs still there,
  still a design or whiteboard and visible to the project (a board file pulled from git can name
  anything). For each, `goalForCard(…, { designs })` adds the line "This card links the design "<title>"
  (artifact <id>): read it with artifacts_read and build to match it." (Autopilot's approved-only goal
  names it by id: "the design artifact <id>"), and the spawn spec gets it as an `artifact` context chip,
  so the agent is told its entry file (`describeContext`). Start an agent (card panel) and Autopilot both
  do this; Autopilot's chip is titled "A design linked to this card".
- **Planning agents** (`checkPlanningOps`) may set `designs` on `add_card` / `update_card` and use
  `link_artifact` / `unlink_artifact` on the cards they added (still in the plan column).
- **Agents**: `board_read` with `cardId` shows `designs` (ids); in the list, `designs: <count>`.
- **Card panel** (`Board/CardDesigns.tsx`): a **Designs** row after Found on the way: each linked design
  with its thumbnail (`ArtifactThumbnail`, `artifacts.thumbnail`), its title as a link that opens it
  (Artifacts, open), and Unlink; a deleted one (or one not visible to the project) shows "Design deleted"
  with Unlink. **Link a design…** searches the designs and whiteboards the board's project may see
  (`linkableTo`, the store's rule). Board cards show an image icon with the count ("N linked designs").
- **Back-links**: a design's details pane has an **On cards** section and its open view a strip
  "On cards: 3 of 7 done", from `artifacts.designCards { id }` → `{ cards, total, done }`
  (`ArtifactStore.cardsLinking`: the boards of the design's project; at most 50 cards, each with `column`
  (the column's name) and `done` (the column is one of the board's done columns, `resolveRoles`;
  `cardColumnState`); `total` and `done` count every linking card, past the 50). Past the 50 the
  section says "Showing the first 50 of N". Each card shows
  "<card> (<board>)" and its column ("Shipped (done)" in green). The strip shows three; its **and N
  more** button opens a dialog with every linked card. On a phone the strip is one 44px button, "On cards: 3 of 7 done",
  that opens this dialog, however few cards there are. A link opens the board on that card (route
  `artifacts { artifactId, open, cardId }`). A design's Plan the build uses the same list to warn that
  the design is already on cards ([screen-artifacts.md › Plan the build](screen-artifacts.md#plan-the-build)).
- **Telemetry**: `board_design_linked { action: link | unlink, by: user | agent }`.

## Images

A person shows an agent what they mean with a screenshot in the card's description (the agent reads it
as an image, not a description of one).

- **Model** (`packages/protocol/src/board-images.ts`): an image is a file of the board artifact,
  `images/<sha256 of its bytes>.<png|jpg|gif|webp>` (`CARD_IMAGE_DIR`), shown by the body's Markdown
  an image whose target is `images/<hash>.png` (alt text `Screenshot`, `cardImageMarkdown`). `cardImageRefs(body)` lists the images a body
  shows, once each, outside code fences; `boardImagePaths(board)` all of them. Types by signature
  (`cardImageType`: PNG, JPEG, GIF, WebP; never SVG), at most 3.75 MiB each (`CARD_IMAGE_LIMITS.bytes`: its
  base64 is 5 MiB, the most the model takes for one image). `cardImageProblem(path, bytes)` says why bytes
  cannot be that path (too large, another type, another hash). `board.json` does not change shape.
- **The name is the content.** The body names each image by its hash, so the approval hash of the body
  (ADR 0037) covers the pictures: an image cannot change under an approved card without the text changing.
- **Card panel** (`CardPanel.tsx`, `Board/cardImages.ts`): while editing the description, paste or drop an
  image (or **Add image**, a file picker) and its Markdown goes in at the cursor on a line of its own
  (`insertImageMarkdown`); a larger one (a phone's photo often is) is re-encoded as WebP first, at 16 megapixels at
  most, the limit of an iPhone's canvas, and as JPEG in Safari, which writes no WebP (`readCardImage`), else refused with a
  toast. Thumbnails show under the text box; "Paste or drop a screenshot to show it to the agent". Pasted
  images stay in memory until **Save**. The rendered description shows them framed (at most 480 px high);
  click one for a dialog with it large. Saved images are read with `artifacts.readFile` and shown as
  `data:` URLs (the window's CSP allows no other source; `renderMarkdown(source, { images })` resolves only
  card image paths, others render as before); a missing file shows its alt text in a dashed box.
- **Saving** (`artifacts.boardApply { …, images? }`, at most 10 per save, `CardImageUpload`): the images
  go with the batch that saves the text, so text and pictures are one version. Main (store
  `syncCardImages`, under the board's lock) checks each one (`cardImageProblem`; a bad one refuses the
  whole batch, nothing written) and adds it only when a card of the new board shows it. Every board
  version also drops `images/…` files no card shows any more (older versions keep them: History brings
  them back). Other files of a board folder are left alone. Agents cannot write images: `board_update`
  carries none, and raw writes of a board are refused.
- **Versions**: every version is a full snapshot, so an unchanged image is **hard-linked** into the new
  snapshot (copied where the file system cannot link): 200 kept versions share one file per image.
- **Agents**: `board_read` with `cardId` lists `images: [{ path, alt }]` and sends each image after the
  text as MCP image content (at most 10, `CARD_IMAGE_LIMITS.toAgent`); a file that is missing or does not
  hash to its name (a hand edit or a merge in a repo board) is never shown, with a line in `imageNotes`.
  `goalForCard` adds "The description shows an image (images/…): board_read returns it so you can look at
  it." when the body has any. Claude Code, Antigravity and Codex all take image content from MCP tools.
- **Repo boards**: `images/` sits in the board's folder under `.oide/artifacts/<slug>/`, so screenshots
  travel with the board through git like the rest of it.
- **Telemetry**: `board_card_images_added { images: CountBucket }` ([telemetry](telemetry.md)).
- Tests: `packages/protocol/src/board-images.test.ts`, `packages/store/test/artifacts-board.test.ts`
  (card images), `packages/mcp-server/src/server.test.ts` (board_read images),
  `apps/desktop/src/renderer/src/screens/Artifacts/Board/cardImages.test.ts` and `Board.test.tsx` (paste,
  save, show, enlarge).

## Acceptance criteria

A light convention, never forced (a new card's description stays empty): a heading
`Acceptance criteria` (any level, any case, an optional trailing colon) in a card's description or a
goal, followed by a list (`- [ ]`, `- [x]`, plain `-`, `*`, `+` or `1.` items).
`acceptanceCriteria(markdown)` (`packages/protocol/src/board.ts`) returns the items of the first such
heading: checkbox stripped, indented continuation lines and nested items joined to their item, empty
items and an introduction paragraph skipped. The list ends at the next heading, a thematic break
(`---`) or a paragraph after it (in a goal, the card's "Latest comments" are not criteria), at most 30 items of at most 500 characters. Text in
code fences (``` or ~~~) is never read, so a heading inside an example is not the card's criteria;
`hasAcceptanceCriteriaHeading` says whether the heading is there at all (even with no item yet).

- **Card panel**: **Add acceptance criteria** under the description while it has no such heading
  (`withAcceptanceCriteria` in `boardModel.ts`): appends the heading and one empty item and puts the
  cursor there. Pressing it again adds nothing (the button goes once the heading is there). Saving
  is an ordinary user edit of the body, so on a queued card it needs a new approval like any other.
  With Settings › Agents › Ask an independent reviewer on, the one-time tip `board.add-criteria` points at the button
  on a queued card with no criteria: "Tell the reviewer what done means".
- **Board**: a card in the queue column without criteria shows a quiet **No criteria** chip (muted
  outline, a tab stop) whose tooltip says "No criteria: the reviewer can only guess." (`NO_CRITERIA_TIP` in
  `lib/badgeTips.ts`). Cards in other columns are not flagged. The readiness panel's Cards station says the
  same under its count ([autopilot › Setup](autopilot.md#setup-readiness)).
- **Planning**: [Plan with an agent](#plan-with-an-agent) writes every card with a `## Acceptance criteria` list.
- **Builder**: when the card has criteria, `goalForCard` adds one line after the ticket: "The
  acceptance criteria above are how this work will be judged." An empty heading adds nothing.
- **Reviewer** ([verification](verification.md#acceptance-criteria)): the reviewer gets the criteria
  of the builder's goal (else of the card) numbered, as data, and must answer each one in
  `submit_verdict` (`criteria[{index, met, note}]`); a verdict that leaves one out is refused with the
  reason, and any unmet criterion makes it `fail`. The verdict keeps the text as reviewed. Unmet
  criteria go first in Send feedback.
- **Card panel**: under **Agents**, each linked agent with a verdict shows "N of M criteria met" and
  the reviewer's answer and note for each criterion; "The card's criteria changed since this agent
  started" when they no longer match.
- **Review** and **Wall**: [screen-review](screen-review.md#the-card) (the criteria, then the checklist),
  [screen-wall](screen-wall.md#reviewer-agents) ("Review: fail · 1 of 4 criteria unmet").

## UI

[screen-artifacts.md](screen-artifacts.md) › Boards.

**The header** (`BoardViewer.tsx` in the shared `ArtifactHeader.tsx`,
[screen-artifacts › Header](screen-artifacts.md#header-artifactheadertsx)) has two fixed rows, so nothing
wraps and nothing moves when a status comes or goes:

- **Row 1, identity and the main actions** (one line): Back to Artifacts, the title with one meta line
  ("Board · oide · v522 · 96 cards · last change by you 1m ago"), then Search cards (`/`), Plan with an
  agent…, **New card**, the gear for Columns and properties, and ⋯ (Sources, Autopilot readiness, Rename,
  Delete).
- **Row 2, the status strip**: the Autopilot switch, its state line, its fix (Trust this project…, Set a
  Queue column…, Check main again), **Approve 3 cards…** while queue cards wait for approval
  ([Approval by a person](#approval-by-a-person)) and Ready: x of y on the left; the GitHub sync line, Sync now and the
  flow line on the right. When the project's local merge queue holds (How work lands › Merge into main), an amber
  line after Autopilot's says why, naming the files and how much waits ("Landing holds: a merge is unfinished in the
  project folder, with conflicts in a.ts: finish or abort it · 27 waiting"), with the button that fixes it; nothing while it moves
  or is paused (`LandingHoldBar.tsx`, [verification](verification.md#local-landing-a-merge-queue-for-verified-work)).
  `localLandingHoldActions` (protocol) gives each hold its actions, and `LandingHoldActions` draws them here and in
  Review's landing note, so both show the same: no accepted checks: **Review and accept checks** (opens the project's
  Checks block; Accept there still asks in the native dialog); push refused: **Try again** (`landing.retry`, this
  project's queue once) and **Change how work lands** (the project's How work lands block); no upstream, or the base
  branch missing on this computer: **Change how work lands**; an unfinished merge or rebase, and main behind or ahead
  (only an older main sends those): **Show changes** (Source control on the project); no git identity: **Copy commands**,
  with both commands in full in a row under the strip (`LandingHoldRow`). A test fails for a new hold with none. Work that waits
  for its next landing try, or that the queue stopped landing, has its own amber line there with the last error
  ([verification](verification.md#landing-retries)). The right side gives way first on a narrow header (flow line, then sync line).
  A board with no project, no source and no shipped cards shows row 1 only.
- **Triage** (ADR 0057, with Autopilot on and Triage approved cards on): the state line says "Triaging 3 approved
  cards…" or "Triage stopped: <reason>" with **Triage again**; queue cards show **Triaging** or **Needs you**; the open
  card shows the verdict under its approval, **Approve as it is** for a card sent back, and **What triage changed**
  since the person approved it ([autopilot › UI](autopilot.md#ui)).

**The open card's title** (`TitleField` in `CardPanel.tsx`) is saved on Enter or when it loses focus; Esc puts the old
title back and saves nothing.

Code: `apps/desktop/src/renderer/src/screens/Artifacts/Board/`.
Search cards (`boardModel.ts` `filterCards`) matches every word of the query in any order across a card's
title, description and property values ("gate flaky" finds "Flaky checks: … the gate"), through the shared
`lib/search.ts` the Wall, Settings and the Marketplace use.

### On a phone

A narrow window (`phone:`) and a finger (`touch:`) are two questions ([phone](phone.md#two-questions-two-variants)): the
layout below follows the first, what is pressed the second. With a mouse in a wide window nothing differs.

- **Columns.** A column takes the width but for 40px, so 28px of the next one shows, and snaps to the left edge. The row above
  (`ColumnNames`, "Go to column") has every column by name with its count (its matches while searching) and marks the one in
  view. A tap goes to it; a collapsed one expands first. Add column comes after the last one.
- **An open card is a sheet** over the whole screen area, the board's header too: Delete and Close at the top, then all the card
  panel has. Close and the browser's Back return to the board, scrolled where it was. A title or a property being typed is
  saved (`guard` in `BoardViewer.tsx` takes the focus from it first); for a description or a comment not saved both ask. The readiness panel is a sheet too, and a card opened from it closes back to it. Both are the same `ResizableAside`
  with its `sheet` prop, so a draft survives turning the phone. While one is open, the box around the board gives up its
  `phone:relative` (`BoardViewer.tsx`), or the sheet would fill only that box.
- **The description comes right after the properties** on a phone, before Move to Approved or Approve, Blocked by, Designs and
  Agents, so a card is read before it is approved; elsewhere it stands after Agents. It is one keyed element that `CardPanel.tsx`
  puts in one of two places, so the order for the keyboard and a screen reader is the one on the screen, and turning the phone
  keeps the text being typed and its focus. After **Move to Approved** the sheet stays where the button was.
- **Nothing drags by touch** (`draggable` is off), so scrolling never moves a card. The `···` of every card and column always
  shows, 44px; a long press opens the same menu. **Move up**, **Move down** and **Move to …** move a card. After a move to
  another column the board stays where it is and the focus goes to the next card, so several cards can go one after another.
- **Approving** is what it is everywhere ([Approval by a person](#approval-by-a-person)): the person's own move to the queue or
  their tap on Approve, for the card as the screen shows it. What the tooltip of **Move to Approved** says is text there
  ("Moving it there approves it for an agent.").
- **A tap on a chip explains it** (a status, a property as "Priority: P1", an agent's state) and does not open the card. Why
  Start triage is off stands under it.
- **Writing.** The description and comment boxes take at most 45% of the visible height and scroll into view with their button,
  above the keyboard. **Add image** opens the phone's photos ([Images](#images)). Delete comment always shows.
- **The header** has Back, the title, Search cards and **More**, which has the rest: New card, Plan with an agent…, Research…, Columns
  and properties, then what ⋯ has elsewhere.
- **Search** (`PhoneBoardSearch`, in the header's `instead`) takes the whole of row 1, and the status rows give their room to the
  matches. The keyboard's Search key closes only the keyboard. Close search and Back drop the text.
- **The status strip is stacked rows** (`STRIP_ROW` and `STRIP_TEXT` in `ArtifactHeader.tsx`), each only when it has something to
  say, its text in full with the buttons beside or under it: Autopilot (also why its switch can't go on; a tap on a held line shows
  the number behind it), the landing hold with its commands, the work that waits for landing (**and 2 more** shows the others), the
  issue sync with why Sync now waits, the flow line. Together they take at most 45% of the visible height, then they scroll.
- **Columns and properties**: a name has a line of its own, its color, role or type and its buttons are under it, and the dialog
  has one scroller. Done and a change of tab save a name still being typed (`saveTyped`): a tap on an iPhone takes no focus from it.
- **Plan with an agent** does not focus the goal by touch, and leaves out its description while the keyboard is open, so the goal
  and Start planning are both in view above it.
- Tests: "On a phone" in `Board.test.tsx`, "on a phone" in `LandingHoldBar.test.tsx`, "by touch" in `PlanDialog.test.tsx`, and by finger
  at 390 × 844 and 360 × 800 `apps/desktop/e2e/phone-board.spec.ts` (the board and its cards, also with a mouse) and
  `apps/desktop/e2e/phone-board-header.spec.ts` (all of the above).

### What the agent is doing

A card says in words how its newest agent is doing, before the agent's name, so nobody has to leave the board to learn
it. `cardAgentState` (`Board/agentState.ts`) gives the state to the tile and to the card panel's **Agents** section
(there for every linked agent), so both say the same:

| State | When |
|---|---|
| Working | it runs |
| Checking | the [verification gate](verification.md) runs the project's checks or the reviewer |
| Fixing | it works on what the gate sent back |
| Verified | the gate passed it |
| Needs you | it counts under Needs you on the Wall (`isNeedsYou`: a permission, a question, an error, a plan limit, a failed gate, checks that did not run, a checks list to accept, paths that need a person, over its budget), or the gate ended on "needs a person" |
| the Wall's own label | anything else: Queued, Ready for review, Paused, Main fails this check too, … (`tileStatusLabel`, `verificationBadge`) |

- The tooltip explains the gate's states (`gateTip`: the round, the reason, what the state means) and says what a
  Needs you is about ("Needs permission.", "Gate failed."). A state that needs no explaining has none, and is no tab stop.
- Amber is only for Needs you; Fixing has the working green, because the agent is on it.
- A tile shows at most two agents, the newest last. The older one keeps its dot and name; its hover title has its state.
  No status code (`needs-permission`) is ever shown or read out.
- **Open review** in the card panel opens [Review](screen-review.md) for that agent (`canOpenReview`): on submitted work
  that is ready or waits for the person, not while the gate checks it or the agent fixes it. A permission or a question is
  answered in Focus, which the agent's name opens. Reviewers, video export sessions and artifact agents have no Review.

### Deleting cards

A card is deleted from the open card (trash button) or from a tile's ⋯ menu (**Delete card**, right under
the Move to … items). Both ask first with the same dialog (`DeleteCardDialog.tsx`): "Delete <title>?",
"The card, its description and comments go. Restore an older version from History to get it back.",
Cancel / Delete card. Only Delete card sends `delete_card`; the screen reader hears "Deleted <title>.".
From the tile menu, focus then goes to the next card in the column (or the previous one, or the column's
New card button when it was the last). There is no undo beyond restoring a board version from History.

### Collapsing columns

A long column (a done column grows without limit) can collapse to a 40px strip: from the column menu
(**Collapse** / **Expand**) or the chevron button in its header. The buttons are `<button>`s with
`aria-label` ("Collapse <name>", "Expand <name>") and `aria-expanded`. The strip shows the column's colour,
its name written vertically, its card count and, while searching, how many of its cards match.

- **A view preference, not board content.** Which columns are collapsed is kept in the renderer
  (`collapsedColumns.ts`, a small zustand store persisted to `localStorage` under
  `oide.board.collapsedColumns`, board id → column ids, at most 200 boards). It survives closing the board
  and restarting oIDE, is per computer, and never goes into the board file: no operation, no new board
  version, nothing an agent sees. A deleted column's id stays in the list harmlessly.
- **Cards still go there.** A card dropped on a strip goes to the bottom of that column; Alt+←/→ and
  **Move to …** move into a collapsed column too (focus then goes to its Expand button, and the
  announcement adds "The column is collapsed."). **New card** from the strip's menu expands it first.
- Telemetry: `board_column_collapsed { role, cards }` on each collapse ([telemetry](telemetry.md)).

### Triage proposed cards

Under the plan column's **New card** row there is a **Start triage** button (agents icon, the same row style;
its accessible name is "Start triage of <n> cards in <column>"). It goes on whichever column
`boardPlanColumn(board)` returns, the column Plan with an agent and Found on the way put new cards in (Proposed
on a new board), so a renamed or moved column keeps it; never on the queue, in progress, in review or done
columns (`StartTriageButton` in `BoardView.tsx`, wired in `BoardViewer.tsx`).

- **A click** sends `artifacts.triageProposed { id }`: main starts the board's triage agent on the cards in that
  column ([autopilot › Triage of proposed cards](autopilot.md#triage-of-proposed-cards)). The new conversation is
  selected in the Agent panel, which opens, and a toast says "The triage agent is reading the proposed cards…".
  A refusal (`busy`, `conflict`, `needs_project`) shows as an error toast with main's message.
- **Disabled, with a title saying why**, when the column has no cards, the board is in no project, or while
  main has not answered the click.
- **While a proposed triage is live** on the board it reads **Triaging…** and opens that conversation instead
  of starting another. The screen knows it by the conversation it started, or by main's title "Triage: <n>
  proposed cards" (`liveProposedTriage` in `boardModel.ts`; main keeps the round's scope to itself); one it
  misses is still refused by main with `busy`, naming it.
- **What the agent may change**: the title, description, properties (existing options only) and blockers of the
  cards of its round while they stay in the plan column, and comments on them ("Triage: needs you —" and a reason on a
  duplicate, done, too big or unclear card). It never moves, adds or deletes a card, never links designs,
  never touches other cards, columns or properties, and gives no verdict (`checkProposedTriageOps`).
- **The person still approves**: triage leaves every card where it was. A card is approved only when the
  person moves it into the queue ([Approval by a person](#approval-by-a-person)).

E2E `apps/desktop/e2e/board-triage-proposed.spec.ts` (tools/fake-claude): with the plan column renamed Inbox and
two cards in it, Start triage is under Inbox and no other column; a click opens the Agent panel on "Triage: 2
proposed cards" and the button reads Triaging….

Tests: `packages/protocol/src/board.test.ts`, `packages/store/test/artifacts-board.test.ts`,
`packages/store/test/board-approvals.test.ts`, `packages/mcp-server/src/server.test.ts` (board tools),
`test/security/board-access.test.ts` (agents cannot set sources), `test/security/board-approval.test.ts` (every forgery path),
`packages/protocol/src/board-plan.test.ts` (plan column, brief, refusals), `test/security/board-plan.test.ts`
(the planning agent adds cards to Proposed with criteria and blockers, never to the queue, and cannot move
or edit cards it did not add), `apps/desktop/src/main/services/artifact-agent.test.ts` (`plan`),
`packages/protocol/src/issue-sync.test.ts`, `apps/desktop/src/main/services/issue-sync.test.ts` (new, changed, closed, no
duplicates, limits, back-off, the card binding), `packages/git/test/gh.test.ts` (`issueList` with the fake gh),
`packages/git/test/pr-draft.test.ts` (the `Closes` line),
`packages/agent-core/src/args.test.ts` and `supervisor.test.ts` (contracts, auto-allow),
`apps/desktop/src/renderer/src/screens/Artifacts/Board/*.test.ts(x)`.
