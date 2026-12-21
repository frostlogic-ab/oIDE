## [2026-12-21] build | E2E: a card's run on the Autopilot screen

New Playwright e2e `apps/desktop/e2e/autopilot-screen.spec.ts`: one card through the line with the fake CLI shows on
the [Autopilot screen](../pages/screen-autopilot.md) (Build 1 run, Checks → Build "Sent back · 1", 1 merged), its run
is traced in Runs with its timeline in order and Open card, and Send back at most 2 set on the send-back edge reaches
the settings Settings › Agents shows. The setup it shares with `autopilot-line.spec.ts` moved to
`e2e/autopilot-setup.ts`; it now switches Triage before dispatch off (ADR 0057 turned it on by default, which had left
the approved card waiting for a triage agent the fake CLI never runs, so `autopilot-line.spec.ts` failed on main).
[Autopilot](../pages/autopilot.md) notes it.
