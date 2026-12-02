## [2026-12-02] build | Checks skipped is not Verified: main's declared checks

"Flaky checks: rerun a failed check once" was marked **Verified · checks skipped** at 11:15 and merged at
11:17, although `.oide/checks.json` had landed on main at 11:08: the branch was older, the main checkout
had no copy, and a reviewer pass was enough for Verified. Fixed in two places:

- **The list comes from main.** `ChecksService.forProject` reads the main checkout's file as before and,
  when it has none, the copy committed on the default branch (local, then `origin/<branch>`;
  `readFileOnDefaultBranch` in `@oide/git`). It now reports `declared` and `fromRef`; Settings › Projects ›
  Checks says where the list came from. The branch's own copy is never read (`.oide/**` needs a person).
- **`checks-missing`.** A new gate state: the project declares checks and none ran (not accepted here,
  turned off in Settings, refused to start, unreadable). Never Verified, no reviewer turn spent, Needs you,
  Wall badge "Checks did not run: merge main" (or ": accept them" / ": turned off"), card comment "Checks
  did not run: <reason>". Landing, auto-merge, the local merge queue and PR fix pushes refuse it. It runs
  again on its own when the worktree changes (main merged in, by hand or by Keep waiting branches
  current) and at once when a person accepts the checks. "Checks skipped" stays only for projects that
  declare none.
- Telemetry: `verification_gate.outcome` gains `checks_missing`.

Pages: [verification](../pages/verification.md#checks-did-not-run-checks-missing),
[screen-wall](../pages/screen-wall.md#verification-gate), [telemetry](../pages/telemetry.md);
[ADR 0036](../../adr/0036-verification-gate.md) amendment.
