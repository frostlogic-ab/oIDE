## [2026-12-02] build | End-to-end test of the Autopilot line

Card "End-to-end line test: from an approved card to Shipped". `test/integration/autopilot-line.test.ts`
drives one approved card through every station (approval, dispatch, checks, reviewer with acceptance
criteria, landing, auto-merge on a protected base, the forge merge, flow numbers) with fake-claude and a
fake forge behind a real `GhCli`, and fails if a station is skipped. Negative runs: a workflow change ends
`needs-person` with nothing published; a rate-limited account starts nothing; a second card waits for the
slot. Playwright: `apps/desktop/e2e/autopilot-line.spec.ts` (board → Wall → Review → board).

The seam it found: the gate's review feedback that leads with unmet acceptance criteria ("Acceptance
criteria not met …") was not recognised by fake-claude as a gate send-back, so the builder never fixed it;
fake-claude now picks `fix-review` for it. `reviewer-criteria` passes once `review-fixed.txt` is in, and a
`review-workflow` scenario was added.

Pages: [autopilot](../pages/autopilot.md#the-line-end-to-end), [testing](../pages/testing.md).
