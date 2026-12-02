## [2026-12-02] build | Main stays green: a failing CI run on main becomes a card

Each change is verified alone, yet two verified changes can break the default branch together, and with
auto-merge and parallel agents nobody watched main's CI. After each background fetch, `MainCiWatcher`
(`apps/desktop/src/main/services/main-ci.ts`) now reads the latest runs on each trusted project's default
branch through the user's `gh` (`GhCli.runList`, `runFailedJobs`), with the PR watcher's rules (trusted,
gh signed in, online, back-off). A workflow that turns red adds one card, author `oide`, outside the queue
on the board with Autopilot on (else the project's first board): the run, the failing jobs and the commits
since the last green run. No second card while it is open; green again is an oIDE comment on it. While
main is red, the auto-merge asks GitHub for nothing new (Settings › Projects › Hold while main is red, on
by default). Readiness gains a tenth station, Main CI (`git.mainCi`), which says why it is not watched.
Telemetry: `main_ci_watch { red | green }`, `pr_auto_merge { held_main_red }`, readiness `main-ci`.

After review: a workflow the latest look did not return is forgotten (a renamed or rarely run workflow no
longer holds the auto-merge for good); one card per failure (a second broken workflow joins the open card);
the watch runs before the round's PR poll; with the background fetch off it says `fetch-off` and never
holds, nor does a look older than a day; the held-head record is one entry per agent.

Pages: [autopilot](../pages/autopilot.md#main-stays-green), [kanban-boards](../pages/kanban-boards.md#main-ci-cards),
[telemetry](../pages/telemetry.md).
