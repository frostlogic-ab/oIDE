## [2026-11-29] build | Review lands project-folder agents with Commit, Push and Archive

An agent started with "Project folder directly" has no branch, and its base is the commit SHA it
started from. Review still offered "Merge worktree into <sha> locally" and Open pull request, which
main refuses, so there was no way to land that work from the UI. Review now detects these agents
(`worksInProjectFolder`) and offers the checkout's own next step instead: Commit in Source control,
Push (or Pull, or the rebase/merge dialog when diverged), and Archive session. The Wall tile no
longer shows Open PR for them. No new telemetry: Pull from Review is counted by the existing
`project_pulled` event (as Source control); Push has no event, as before. Pages: [screen-review](../pages/screen-review.md).
