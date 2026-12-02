## [2026-12-02] build | Cards follow the gate, not the first submit

`BoardFollowService` moved a linked card to In review on every `ready-for-review`. With the
verification gate on, that is when oIDE starts checking, so the board said In review while the gate
was checking, while the builder fixed a failure, and after "Gate failed". Now, with the gate on, the
card stays In progress until the gate ends (`verified`, `failed`, `needs-person`) and moves once, with
the outcome leading the oIDE comment ("Verified · checks 4/4 · reviewer pass", "Gate failed after 3
rounds: <reason>", "Needs a person: touches <paths>"). Gate off, not applicable or stepped aside: on
the submit, as before. Wiring: `gateActive` (`VerificationService.active`) and `gateEnded` from
`notifyReady` in `services/core.ts`. See [kanban-boards](../pages/kanban-boards.md#cards-follow-their-agents)
and [verification](../pages/verification.md#board-cards); [telemetry](../pages/telemetry.md)
(`board_card_followed` `in_review` now counts the gate's end with the gate on; no new event).

Investigated: on 2026-12-01, 18 cards whose branches were merged stayed In review. The running oIDE
was the 0.12.0 release, started 13:32 UTC (`main.log`), and board-follow reached `main` only at 22:12
UTC (`a8ea9f0e`), so nothing followed any card: the cards checked carry no oIDE-authored comment,
which board-follow writes on every submit. The agent logs of the cards checked show the builders archived
`merged` with their worktrees removed, that is through the local Merge (`git.mergeLocal` →
`archiveMerged`), which a current build follows to Shipped. Not a code bug in either path; an
integration test now covers the other suspect too: an agent started by a board's artifact agent with
`agents_start { card }`, merged locally, moves its card to Shipped.
