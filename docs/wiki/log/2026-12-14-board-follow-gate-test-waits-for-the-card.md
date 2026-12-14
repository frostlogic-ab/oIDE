## [2026-12-14] build | Board-follow gate test waits for the card before answering the prompt

CI on main (eee3ceb) failed in `test/integration/board-follow.test.ts` (gate on): a board version saved before a
gate state still had the card in Approved. The test links the card after the agent started, and board-follow moves
it to In progress on its own queue; on ubuntu-latest the fake agent submitted, and the gate published `checking`,
first. The test now answers the agent's prompt (before `npm test`) only once the card is In progress, so the gate
cannot start before the card caught up. No product change. See [testing](../pages/testing.md).
