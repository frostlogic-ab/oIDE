## [2026-12-22] build | A message sent while a launch ends is delivered

A request sent while the orchestrator's CLI restarted (Bypass all permissions switched) could stay unsent until the
next message. `Supervisor.launch()` gives out its idle status while `launching` is still true; the orchestrator service
sends its waiting words on that summary, so `send()` held them, and nothing looked at the held messages again. Now the
end of `launch()` hands them to `wake()` (paused, queued and Max running still hold them); a waiting `restartWhenIdle`
goes first and its launch delivers them. The bypass e2e spec no longer waits for the CLI before its second request.

Pages: [agent-supervisor](../pages/agent-supervisor.md) (Lifecycle and queue); [orchestrator](../pages/orchestrator.md)
already promised this.
