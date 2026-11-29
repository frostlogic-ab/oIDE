## [2026-11-29] build | Finished agents stay ready for review when their idle process ends

A user's agent had submitted for review and its PR was open. Overnight its idle `claude` process was
ended by Windows (exit code `0xC000013A`, console closed). The reducer treated every non-zero exit as a
crash, so the tile came back as Error with a Resume button. Resume relaunched with `--resume` and,
having nothing to send, set the idle status to `has-question`: the finished agent now said "Has a
question".

Two fixes in `packages/agent-core`:

- `AgentReducer`: an `exit` after the turn settled (`has-question`, `ready-for-review`, `done`) keeps
  that status and records the exit code. A non-zero exit during a turn is still an error.
- `Supervisor.resume`: with nothing to send, a resumed agent goes back to `ready-for-review` when it
  submitted and no message was sent since (`AgentReducer.reviewStands`), otherwise `has-question`.

Pages: [agent-supervisor](../pages/agent-supervisor.md).
