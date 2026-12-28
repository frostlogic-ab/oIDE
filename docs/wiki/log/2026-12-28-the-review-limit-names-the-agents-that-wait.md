## [2026-12-28] build | The review limit names the agents that wait

The board's Autopilot line said "too many agents wait for your review", though it also counts questions, permissions, errors,
failed gates and more, over every board and project. It now says "5 agents wait for you (limit 5)", with **Show them** beside
it: a list of those agents with their title, project and what each waits for; a row opens Review for finished work and Focus
for the rest. Main sends them with the hold (`AutopilotBoardStatus.waitingForYou`: the count, the limit and the first 20, from
`personWaitOf`, which `waitsForPerson` now uses), so the open list follows main. An older main sends none: no number, no list.
Telemetry: `autopilot_waiting_list`. Updated: [autopilot](../pages/autopilot.md#ui), [telemetry](../pages/telemetry.md).
