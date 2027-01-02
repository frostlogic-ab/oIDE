## [2027-01-02] build | The Autopilot line says an agent waits for the vault

The marker of an agent that the Vault holds said "Needs permission" (or "Needs you" before its start) on the Autopilot line, and "Waits for the
vault" on the Wall. `liveStatus` (`screens/Autopilot/runs.ts`) now asks `heldByVault` too, after the error and before the
question, and shows it in amber.

The markers stay memoised on the agents alone: the wait is `vaultWait` on the agent's summary, so its start and its end each
bring a new summary.

Test: `Autopilot.test.tsx`. Page: [screen-autopilot](../pages/screen-autopilot.md).
