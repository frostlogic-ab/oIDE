## [2026-12-02] decision | How work lands: one choice per project

Card "Choose how a project lands work: Pull request or Merge into main". Landing had three switches in two
places (global "Open pull requests on their own", per-project forge auto-merge, per-project local merge queue).
They are now one choice per trusted project, Settings › Projects › How work lands: Manual (default), Pull
request (opens or updates the PR; forge auto-merge sits under it) or Merge into main (the local merge queue,
with "And push main" under it). Stored as `agents.landing.mode[projectId]` in local settings only; main refuses
any mode but Manual for an untrusted project, Merge into main without declared checks, and the old switches,
and confirms Merge into main natively the first time. A one-time startup migration maps the old switches so no
project changes behaviour. The queue now holds without accepted checks (`no_checks`) and stops after a refused
push (`push_refused`, toasted once with git's reason and a hint to choose Pull request). The readiness checklist
and Review's summary panel show the mode. Telemetry: `landing_mode_changed { mode }`.

ADR 0038 amendment "One choice per project". Pages: [verification](../pages/verification.md),
[screen-settings](../pages/screen-settings.md), [screen-review](../pages/screen-review.md),
[autopilot](../pages/autopilot.md), [git-worktrees](../pages/git-worktrees.md), [telemetry](../pages/telemetry.md).
