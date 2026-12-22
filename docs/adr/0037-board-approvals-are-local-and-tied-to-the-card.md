# ADR 0037: Board approvals are local and tied to the card's content

- Status: accepted
- Date: 2026-12-01
- Relates to: [ADR 0022](0022-kanban-boards.md) (kanban boards), the Autopilot dispatch card (the board
  starts agents for approved cards), which builds on this; SEC-26 (board text is untrusted).

## Context

Autopilot takes a card a person approved to a verified pull request without that person. Before the
board can start agents, it needs proof that a **person on this machine** put a card in the queue.
`board.json` cannot hold that proof: a repo board is a file in git, an agent can edit it in its
branch, a teammate's copy arrives by `git pull`, and `move_card` records nothing about who moved a
card. Anything written into the file (an `approved: true`, an approver's name, a hash) could be
forged by any of them.

The board also needed which column is the queue (and which columns mean in progress, in review and
done), and which cards wait for others.

## Decision

- **Roles and blockers live in the board** (`board.json`, still `version: 1`, optional fields):
  `roles { queue?, inProgress?, inReview?, done?[] }` and `card.blockedBy[]`. They are planning data,
  not proof. Only the user sets roles (`set_roles` is refused from agents by `applyBoardOps`, main
  and the MCP server); agents may set `blockedBy`. A board without `roles` has no queue.
- **Approvals live in oIDE's database**, never in the file: `ui_state` key `boardapproval:<boardId>`,
  per card `{ columnId, contentHash, approvedAt }` (`BoardApprovals`, `packages/store`).
- **Written only in the user's path in main, for what the user saw**: `artifacts.boardApply` (author
  `user`) approves a card the batch added into the queue column, or an existing card it moved there
  whose `cardContentHash` before the batch equals the one the screen sent (`seen`); a card an agent or
  a pull changed after the screen last showed it is moved but not approved. `artifacts.boardApprove`
  (the Approve button) approves one card, under the board's lock, only in the queue, and only if the
  card still hashes to `seen` (required; else `conflict`). The hash is a dependency-free SHA-256 in
  `@oide/protocol`, so the renderer and main compute the same value. No MCP tool, extension API,
  import, raw save, restore, rescan or agent-created board writes one.
- **The user's own edits keep their approval**: when the user's batch edits a card that held a valid
  approval and it stays in the queue, the record takes the new hash. An agent's or a pull's edit voids it.
- **One approval is good for one stay in the queue.** It is dropped whenever the card leaves the
  queue column, whoever moved it, even if it comes back in the same batch (`applyBoardOps` returns
  every column change, `moves`); when the card or board is deleted; when the queue role moves. Every
  commit of a board, through any path, and every rescan prunes.
- **Tied to the content.** `contentHash` is the sha256 of the card's title, body and blockers. When
  an agent or a pull changes any of them, the card reads "Changed since you approved it" and is not
  approved until the person approves again. Properties and comments are not covered (an agent's
  progress comment must not void the approval).
- Agents never see approvals (`boardForAgent`).
- **Spending one** (`ArtifactStore.consumeBoardApproval`) checks, under the board's lock, that it is
  still `approved`; a `changed` approval is never spent.
- **Files are mended, operations are strict.** A board file whose blockers name missing cards or make
  a loop, or whose roles name missing columns (a git merge of two branches), is mended when read
  instead of becoming unreadable; operations still refuse all of these.

## Consequences

- An approval does not travel: a teammate's approvals are not yours, and a fresh clone has none.
  That is the point; Autopilot acts only on what a person on this machine approved.
- A pull that moves an approved card out of the queue and back between two rescans is not seen as
  leaving; the content hash still holds it to what the person approved.
- An older oIDE build drops `roles` and `blockedBy` on its next write of the board (plain
  `z.object`s strip unknown keys). Approvals are unaffected; a board that lost its roles has no queue
  until the user sets one again.
- Accepted risk: roles are in the file, so an agent can change them through git (edit `board.json`
  in its branch, then a merge or pull), for example make the queue the column the user usually drops
  cards in. Existing approvals do not survive it (their column is no longer the queue), and a new one
  still needs the user's own move or Approve on content they saw; `board_update` and agent-created
  boards cannot set roles. Keeping the queue column locally is left for later.
- The dispatch card reads `ArtifactStore.boardApprovalOf` and spends an approval with
  `consumeBoardApproval`.

## Amendment (2026-12-07): oIDE's fixer card is approved by a setting

**Context.** When main fails a declared check, Autopilot holds every start of that project
([ADR 0039](0039-autopilot-dispatch.md), `main_failing`) and waits for a person while approved cards pile up.
The person wants oIDE to fix main itself, which needs a card that starts without a person's move or Approve.

**Decision.** One exception, and only one: the card oIDE adds for a failing main (`MainFixService`, wiki
[autopilot › Fix main on its own](../wiki/pages/autopilot.md#fix-main-on-its-own)) counts as approved by the
person's setting Settings › Agents › Autopilot › **Fix main on its own** (`agents.autopilot.fixMain`, per project,
on unless turned off; local settings only, never `.oide/` or a board).

- The proof is oIDE's own record, never the board file: `ui_state` key `main-fix:<projectId>` with the board, the
  card id and the `cardContentHash` of the card as oIDE wrote it. It holds only while the card sits in the queue
  column, reads exactly as written (any edit, by anyone, makes it an ordinary card a person must approve), the
  setting is on and main still fails. A card someone else gave the same title is never adopted.
- It is spent like an approval, once (`spend`, then the agent's id), so a crash or a restart never starts a
  second agent on it.
- The card panel shows "Approved by setting: Fix main on its own" (`artifacts.boardApprovals` returns it with
  `by: 'setting'`); the person can still edit it, move it out or close it.

**Consequences.** A person's approval is still the only way any other card starts. The fixer card's body quotes
up to 4 KB of the failing check's output, which the agent reads as part of its goal: untrusted text, as the check
output it sees when it runs the checks itself. It is quoted in a code fence and kept in memory only until the
card is written.

## Amendment (2026-12-21): Autopilot triage keeps the approval

[ADR 0057](0057-autopilot-triages-approved-cards-before-dispatch.md): with Autopilot and its triage setting on, the
board's triage agent (started by main only, `AgentSpec.boardTriage`) may edit the title, body, blockers and
properties of the approved cards in its round without voiding their approval: main runs its batches through
`BoardApprovals.afterTriage` with the round's card ids, and the record takes the new hash. Every other agent's or
pull's edit still voids it. The record gains `triage { at, verdict?, note?, approvedVersion }`, written by main only.

## Amendment (2026-12-22): the orchestrator approves cards for the person

**Context.** The decision above says no MCP tool writes an approval. The orchestrator
([ADR 0059](0059-an-orchestrator-agent-the-person-talks-to.md)) acts for the person, yet it could not approve a card
when asked: `board_update` approves nothing, and the person's own commands need `seen`, a hash `board_read` never
gives it. A person who said "approve the login card" got a card in the queue that Autopilot never starts.

**Decision.** One MCP tool may lead to an approval: `cards_approve`, offered to and accepted from the orchestrator
only. `board_update` still approves nothing for any agent, the orchestrator included, so a move never becomes an
approval by accident.

- **For the person**: refused in a turn the person's words did not start (a turn woken by one of oIDE's notices or a
  subagent's report), also with Bypass all permissions on ([ADR 0063](0063-the-orchestrator-can-skip-its-approvals-when-the.md)).
- **On content it read**: it names the board `version` it read. Main compares each card's `cardContentHash` at that
  version with the card now, before the countdown and again after it. One card that changed, was deleted or is unknown,
  or a version no longer kept, and nothing is approved.
- **After the countdown**: one countdown per call names the cards; the person can cancel it. Bypass all permissions
  skips it, as for every other countdown.
- **No second writer**: main sends `artifacts.boardApply` (`move_card` with `seen`) and `artifacts.boardApprove` through
  the window's router, so the checks under the board's lock are the ones above.

**Consequences.** What the orchestrator read is not proof of what the person saw: the person trusts it to tell them
what a card says, and the pill shows titles only. With Bypass on, a card is approved with no countdown when the
person's turn asks for it.

**The same rule for `oide_invoke`** (added later on 2026-12-22). The rule about the person's turn first covered
`cards_approve` only, so in a turn a notice woke the orchestrator could still approve work with the person's own
commands. Now `oide_invoke` refuses, in such a turn, `artifacts.boardApprove` and every `artifacts.boardApply` batch
that would approve a card or change an approved one in the queue (`boardApplyApproval`): before any countdown, with
Bypass on or off. A batch that approves nothing still runs, and so does every other command, under its own countdown.
