## [2026-12-02] decision | A changed checks list holds the gate, never skips it

Cause of the "Verified · checks skipped" run this afternoon: a change to `.oide/checks.json` (each check
gained `rerunFiles`, part of the accepted hash) was merged on main, nobody had accepted it on this machine,
and the oIDE build running then read a list that was not accepted as no list. Every gate after it skipped
its checks; a reviewer pass made the work Verified, and landing opened PRs (one merged).

What holds now ([verification](../pages/verification.md#a-changed-checks-list), ADR 0036 amendment): git
failing on the default branch's list is unreadable, never "no file" (`missing: 'unreadable'`); the reasons
lead with what happened ("The checks list changed: accept it in Review", "Checks file unreadable"); a
changed list raises one notice per project, counts once under Needs you and gets one Wall banner with
Accept, which re-runs every held gate; PR opening, local landing and auto-merge refuse Verified work whose
checks were skipped in a project that declares checks, and such old records have their checks run after a
restart and on accept (the reviewer's pass on the same worktree holds). Regression test:
`checks-list-change.test.ts` (real git, a list change merged on main, then branches submit). Telemetry:
`verification_gate.missing` ([telemetry](../pages/telemetry.md)).
