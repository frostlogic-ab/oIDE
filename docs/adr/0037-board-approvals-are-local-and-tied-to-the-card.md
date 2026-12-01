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
- **Written only in the user's path in main**: `artifacts.boardApply` (author `user`) approves the
  cards the batch moved or added into the queue column; `artifacts.boardApprove` (the Approve button)
  approves one card, under the board's lock, only in the queue, and only if the card still reads as
  the user saw it (`seen`, else `conflict`). No MCP tool, extension API, import, raw save, restore,
  rescan or agent-created board writes one.
- **One approval is good for one stay in the queue.** It is dropped whenever the card leaves the
  queue column, whoever moved it, even if it comes back in the same batch (`applyBoardOps` returns
  every column change, `moves`); when the card or board is deleted; when the queue role moves. Every
  commit of a board, through any path, and every rescan prunes.
- **Tied to the content.** `contentHash` is the sha256 of the card's title, body and blockers. When
  an agent or a pull changes any of them, the card reads "Changed since you approved it" and is not
  approved until the person approves again. Properties and comments are not covered (an agent's
  progress comment must not void the approval).
- Agents never see approvals (`boardForAgent`).

## Consequences

- An approval does not travel: a teammate's approvals are not yours, and a fresh clone has none.
  That is the point; Autopilot acts only on what a person on this machine approved.
- A pull that moves an approved card out of the queue and back between two rescans is not seen as
  leaving; the content hash still holds it to what the person approved.
- An older oIDE build drops `roles` and `blockedBy` on its next write of the board (plain
  `z.object`s strip unknown keys). Approvals are unaffected; a board that lost its roles has no queue
  until the user sets one again.
- The dispatch card reads `ArtifactStore.boardApprovalOf` and spends an approval with
  `consumeBoardApproval`.
