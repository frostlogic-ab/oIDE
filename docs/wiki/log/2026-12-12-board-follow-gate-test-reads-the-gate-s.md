## [2026-12-12] build | Board-follow gate test reads the gate's states from events

CI on main (1f3091c) failed in `test/integration/board-follow.test.ts` (gate on): the poll never saw `fixing`.
Since the gate says `checking` the moment an agent submits (`noteSubmitted`), a fake-claude fix turn leaves
`fixing` within milliseconds. The test now reads every gate state from the emitted `agents.summary` events
and checks the card was In progress in the board version saved last before each one; it still asserts every
polled look too. No product change. See [testing](../pages/testing.md).
