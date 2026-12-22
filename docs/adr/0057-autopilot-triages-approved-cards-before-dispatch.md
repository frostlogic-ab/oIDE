# ADR 0057: Autopilot triages approved cards before dispatch

- Status: accepted
- Date: 2026-12-21
- Departs from: [ADR 0037](0037-board-approvals-are-local-and-tied-to-the-card.md) (only the person's own edits
  keep an approval) and [ADR 0039](0039-autopilot-dispatch.md) (Autopilot starts every approved card). Builds on
  the board's planning agent (`AgentSpec.boardPlan`, kanban-boards.md › Plan with an agent).

## Context

With Autopilot on, a card a person moves into the queue column starts a builder within seconds, exactly as
written. Cards are often rough: wrong file paths (so the file-overlap ordering in `services/card-files.ts`
guesses wrong), vague acceptance criteria, missing blockers between cards approved together. People want an
agent to tidy approved cards in the board's chat before any builder picks them up.

Under ADR 0037 that is self-defeating: any agent's edit of a card's title, body or blockers makes it "Changed
since you approved it", so a triaged card would wait for the person again, which is the work triage was meant
to save.

## Decision

**Triage gates dispatch.** With Autopilot on for a board and Settings › Agents › Autopilot › Triage approved
cards on (`agents.autopilot.triage`, on by default, local settings only), an approved card starts only after
the board's triage agent gave it a verdict: `ready` (Autopilot may start it) or `needs_person` (it waits, with
a note of at most 500 characters shown as plain text). While approved cards wait for one, the board's hold
reason is `triaging`; its status counts `untriaged` and `needsPerson` cards. With the setting off, dispatch is
as in ADR 0039.

**The triage agent's edits keep the approval, and only its edits.** The triage agent is a board's artifact
agent started by main only (`AgentSpec.boardTriage`, refused from Spawn, agents and extensions with
`forbidden`, like `boardPlan`). Main runs its board batches through `ArtifactStore.updateBoardFrom` with the
card ids of its round (main's own record, never the agent's word): a card of that round that held a valid
approval before the batch and is still in the queue keeps it, and the record takes the new `contentHash`
(`BoardApprovals.afterTriage`). Everything else is pruned as after any change: an edit of a card outside the
round, by any other agent, or by a pull still voids the approval; a card that leaves the queue loses it.
Triage may change the title, body, blockers and properties of its round's cards (the exact rights are its own
card: `checkTriageOps`).

**The record stays in main.** The approval record (`ui_state`, ADR 0037) gains an optional
`triage { at, verdict?, note?, approvedVersion }`. `approvedVersion` is the board version that shows the card
as the person approved it (set at triage's first edit or verdict), so the card panel can show what triage
changed. A verdict is written only by main (`BoardApprovals.setTriage`, only on an `approved` card); no MCP
path, extension, board file, import, restore or rescan writes one. A fresh approval (a move into the queue,
the Approve button) starts with none. The person's own edit of an approved card keeps the verdict, and
moves `approvedVersion` to that edit.

**The triage agent is boxed in.** Read-only on the project (it works in the board's artifact folder), never
Bypass, no web tools, no subagents, no `agents_start`, Claude Code only. Main and the supervisor refuse
`boardTriage` outside a board's artifact folder, for another CLI, or in Bypass.

## Consequences

- **Risk accepted:** text the triage agent reads (card bodies, comments, the project's files) can carry
  injected instructions that make it rewrite a card the person approved, and that rewrite keeps the
  approval. Mitigations: the approved version is kept, so the card panel shows exactly what triage changed;
  triage cannot move, add or delete cards, or touch cards outside its round; and the builder's work still
  passes the verification gate, whose reviewer judges it against the triaged criteria.
- A card a person edits while it is being triaged keeps its approval (their own edit) and its verdict.
- Autopilot starts one turn later per card (the triage turn), and that turn uses plan usage; turning the
  setting off restores ADR 0039's behaviour.
- The verdict is local to this machine, like the approval it belongs to.

## Amendment (2026-12-21): a proposed round

The same triage agent can also go over the cards waiting in the plan column (`boardPlanColumn`: "Proposed" on
a new board, whatever its name) *before* a person approves them. A round has a scope (`BoardTriageScope`:
`approved` or `proposed`) in main's round record. A proposed round edits unapproved cards only, so none of the
approval logic above applies: no approval to keep (`BoardApprovals.afterTriage` is not called), no
`approvedVersion`, no `triage_card` verdict. A card that needs the person gets an oIDE comment starting
"Triage: needs you —" with a one-line reason instead. Its rights (`checkProposedTriageOps`) are those of an
approved round, on round cards still in the plan column: a card the person moved out of it is refused
(`not_plan`), and any move is refused, above all into the queue. The person still approves by moving cards.

## Amendment (2026-12-22): triage uses the account pool

Triage ran on the project's default Claude Code account only. Once that account was rate-limited, signed out or at
the usage ceiling, no approved card got a verdict, so builders stopped too while another account in Autopilot's
pool (ADR 0039 amendment 2026-12-09) was free.

A new triage conversation for approved cards now starts on the member the pool's pick chooses, with the same
function and account lines as a builder's start. The differences:

- only Claude Code members count. With `spawn_default`, no Claude Code member, or a `custom:` lead model it stays on
  the project's default account;
- a full computer does not hold it (an artifact agent takes no running slot, ADR 0017), and it does not move round
  robin's cursor, so builders keep their turn order. It still counts for the pace of its account.

A live conversation cannot change account. When its account is held and another member is free, Autopilot starts a new
conversation there; the new one is then the board's live one, and the board's limit of live conversations still
applies. This includes a conversation that hit the rate limit during its turn: oIDE never resumes one by itself, so
waiting would stop the board until a person acts. The new conversation takes over the cards without a verdict, and
main empties the old one's round, so two conversations never write to the same cards. Waiting for the pace does not lead to a new conversation: it ends within a minute. The person's own Start
triage (the proposed round) stays on the default account.
