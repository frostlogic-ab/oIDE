## [2026-12-29] build | Cancel in the checks question is not an error

Cancel in "Run these checks on agents' work?" raised an error toast that stayed until it was closed. Main now throws
`declined` for a no (it was `forbidden`, as for an untrusted project), and no screen shows an error for it: the held-checks
line on Agents, Review, Settings › Projects (Accept and Save checks), the board's Autopilot readiness and the Autopilot
screen's project settings. Other refusals keep their toast. The readiness panel and the project settings now use
`useAcceptChecks` instead of their own copy. The orchestrator still reads a no as `forbidden`, with the same words. See
[verification](../pages/verification.md).
