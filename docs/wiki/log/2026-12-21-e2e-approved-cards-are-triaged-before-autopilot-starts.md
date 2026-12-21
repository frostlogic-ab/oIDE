## [2026-12-21] build | E2E: approved cards are triaged before Autopilot starts them

`apps/desktop/e2e/autopilot-triage.spec.ts` runs triage before dispatch (ADR 0057) end to end in the real app:
two cards approved by Alt+→, the Triaging line and chips, the triage conversation in the Agent panel, card A's
kept approval with What triage changed and its builder started on the triaged body, card B's Needs you with no
builder; and, with the setting off, a card that starts with no triage. fake-claude gained a `triage` scenario,
picked for any agent with the triage contract and driven by `[fake-triage:…]` markers in card bodies.
Pages: [testing](../pages/testing.md) (the spec and the scenario row).
