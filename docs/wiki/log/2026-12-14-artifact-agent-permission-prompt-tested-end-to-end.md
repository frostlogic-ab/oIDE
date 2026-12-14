## [2026-12-14] build | Artifact agent permission prompt tested end to end from the Wall

An artifact agent is off the Wall (ADR 0017, amendment 2026-12-07), so its permission prompt has to reach a person
some other way. The whole path is now tested: an integration test in `test/integration/artifact-agent.test.ts` (summary
with `pendingPermission`, the `notify` event, the desktop notification whose click sends `artifacts.openRequested`,
badge and taskbar flash, only the exact request id resumes the turn) and an e2e in `e2e/artifacts.spec.ts` (toast with
Open, Artifacts rail mark, prompt in the Agent panel, tab mark when another conversation is selected, Allow ends the
turn). Both use fake-claude's new `mcp-permission-call` scenario, which replays the real CLI's recorded prompt-tool call.

Gap found and fixed: in the Agent panel's width the prompt's buttons did not wrap, so a long project name pushed
**Deny** out of sight; the button row now wraps (`PermissionPrompt.tsx`). Not covered: Auto mode leaving an action to
the person, as no recording shows one yet.

Pages: [screen-artifacts](../pages/screen-artifacts.md), [testing](../pages/testing.md).
