## [2026-12-09] build | A landing hold says why, names the files and shows on the board

27 Verified cards sat in In review for hours while the local merge queue held on a dirty main checkout, and
nothing said why: no `main.log` line, nothing on the board, only "main has local changes" in the status bar.
Now every hold explains itself where people look.

- `GitService.localMainCheck` names the cause: the first 5 dirty paths (and how many more) for `main_dirty`, the
  checkout's branch for `main_not_base`. `LocalLandingProjectStatus` gains `holdingSince` and `holdingDetail`
  (optional, backward compatible).
- `LocalLandingService` logs one `info` line when a hold starts, changes reason or files, and ends; counts it
  once in telemetry (`local_landing` `held` with `reason` and a bucketed `queued`); and after 10 minutes with
  work waiting shows one warning toast with Show changes (Source control on the project), once per hold.
- The board header's status strip (`LandingHoldBar.tsx`) and Review's landing note for a queued agent say
  "Landing holds: main has local changes in .oide/config.json · 27 waiting", with Show changes.

Pages: [verification](../pages/verification.md#local-landing-a-merge-queue-for-verified-work),
[kanban-boards](../pages/kanban-boards.md#ui), [telemetry](../pages/telemetry.md).
