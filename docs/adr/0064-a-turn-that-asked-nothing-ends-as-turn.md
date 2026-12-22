# ADR 0064: A turn that asked nothing ends as Turn ended

- Status: accepted
- Date: 2026-12-22
- Departs from: build brief, status table ("Has a question: the turn ended (`result`) without the agent
  calling `oide.submit_for_review`"). Extends [ADR 0016](0016-follow-up-turns-return-to-ready-for-review.md) and
  [ADR 0026](0026-artifact-agents-end-ready-for-review.md).

## Context
`has-question` was the fallback for every turn that ended without a submit. ADR 0016 and ADR 0026 took out agents with
an earlier review and artifact agents; for everyone else "All done." was still a question. Needs you, the "has a
question" notification, the app icon badge, Usage › Flow's waiting time and the orchestrator's notice ("waits for an
answer in its chat") all believed it. `done` cannot stand in: main archives an agent that reaches it.

## Decision
A new status, `turn-ended` ("Turn ended", neutral colour). When a turn ends without `submit_for_review` and no earlier
rule applies, the reducer gives `has-question` only when the turn did not fail and its final message asks something
(`asksUser`), else `turn-ended`. An interrupted turn is `turn-ended`.

- Where a status means "idle, the turn is over" (archive, reply, a reviewer without a verdict, a dropped gate or PR fix),
  `turn-ended` counts like `has-question`. Where it means "waits for the person's answer" (Needs you, badge, waiting
  time, artifact marks) or "still on a turn", it does not.
- Merge conflicts oIDE sent are dropped when their turn ends as `turn-ended`: a question keeps them because the answer
  continues the resolution, and here there is no question. They are sent again later.
- An automatic PR fix is still not sent to a `turn-ended` agent, as before; the held note says why.
- Autopilot: a builder in `turn-ended` still counts as waiting for a person (back pressure, the line's Needs you stage).
- It notifies as "<title> ended its turn" under the ready-for-review switch; no new setting.
- Resume with nothing to send works the status out from the last message (a standing review wins), and a stored
  `has-question` whose last message asks nothing is read as `turn-ended`.

## Consequences
- Needs you, the badge and the waiting time in Usage › Flow count only agents that wait for an answer. Waits recorded
  before this change stay as they were.
- `asksUser` still errs towards a question. A request it does not recognise now shows as Turn ended, outside Needs you;
  the notification and the tile show the last message, so it is not lost.
- Extensions see one more `AgentStatus` value; the public type already allows unknown ones.
- No telemetry change: no event carries this status (`agent_finished` never had `has-question` either).

## Amendment (2026-12-23): Waiting on a job
An agent that ends its turn while a publish, a build or a test run it started goes on in the background is not done: its
CLI wakes it when the command ends. As `turn-ended` it was told as finished. Keeping it `running` (the rule until
2026-12-14) let a dev server hold a Max running slot for ever. So there is one more status, `waiting-on-job` ("Waiting on
a job", the running green): a turn end that would be `turn-ended`, while a command of the agent's still runs.

- A question, a submit and an artifact agent's report still win. It holds no slot and counts as `turn-ended` wherever
  that means "idle, the turn is over"; it is never in Needs you.
- It becomes `turn-ended` when the last command ends or the process exits, and after a restart.
- It notifies nobody. The CLI takes the command off its list just before it wakes the agent, so the `turn-ended` that
  follows is told, to the person and to the orchestrator, only when it lasts 5 seconds.
- An action Auto mode blocked in that turn still needs the person at once (`waitsAfterAutoBlock`): the running command
  does not do what was blocked, and a dev server would hide it for ever.
- Autopilot counts it as building. After 60 minutes (`jobWaitSince`) it counts as waiting for a person, so a builder that
  left a dev server running and never submitted is noticed.
