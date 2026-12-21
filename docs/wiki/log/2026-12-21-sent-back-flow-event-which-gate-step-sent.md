## [2026-12-21] build | sent_back flow event: which gate step sent the work back

New local flow kind `sent_back` (migration 18 rebuilds `flow_events` with it in the CHECK list): one row per delivered
send-back of the verification gate, `value` 0 the checks, 1 the reviewer, 2 merge conflicts with main. Written through
`VerificationService`'s `onSentBack` option, wired in core to `AgentsService.noteFlow`. Usage › Flow ignores it; the
Autopilot screen splits its loops with it. No telemetry. Pages: [screen-usage](../pages/screen-usage.md),
[storage](../pages/storage.md).
