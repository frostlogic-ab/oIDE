## [2026-12-15] build | Agent panel and Focus show what Auto mode blocked, with Retry and ask me

After an Auto-mode block, the conversation showed only a failed tool line. Now, in Focus and in an artifact's Agent
panel (both use Focus's rows), a call the classifier blocked reads **Blocked by Auto mode**, with the classifier's
reason when expanded. While `AgentSummary.autoBlocked` is set, `AutoBlockedBanner` above the composer names the
action and offers **Retry and ask me** (`agents.setMode` `default`, never Bypass, then one message asking for that
exact action, which the permission prompt then asks about) and **Dismiss**. New renderer telemetry event
`auto_block_answered { action, surface }`. Pages: [screen-focus](../pages/screen-focus.md),
[screen-artifacts](../pages/screen-artifacts.md), [telemetry](../pages/telemetry.md); user guide
`docs/site/guide/agents-and-permissions.md` › When Auto mode blocks an action.
