## [2026-12-13] build | Fix main: Variations count and a gate batch test that raced a loaded machine

CI failed on main at 8838fca (release 1.8.0, versions only) with two timing faults, one per runner.
The Variations view ([screen-artifacts](../pages/screen-artifacts.md)) said "3 other variations are left" right
after Use this one, until the files list refreshed: it counted the variant just used among the others. It now
leaves it out, so the count is right at once (this had already failed main three times).
The gate batch test "review while the checks wait: a submission whose fast checks start at once …"
([verification](../pages/verification.md) › Fast checks first) raced: on a loaded runner the first submission's
fast checks passed before the other one's gate run was queued, so it went alone and no batch ran. The test now
holds whichever submission starts its fast checks first until the other one waits (either may queue first), the case it means to cover.
