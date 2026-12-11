## [2026-12-11] review | Landing confirmations and security page follow ADR 0038 amendment 2026-12-10

Since landing builds its merge commits with git and no checkout, the project folder no longer has to be clean, on
main, not behind or not ahead. The "Merge Verified work into main" and "Also push main" confirmations in main
(`handlers/settings.ts`) still listed those conditions and said oIDE pushes the project folder's branch; they now say
main moves only as a fast-forward, the merge is not made in the project folder (nothing there holds it or is pushed),
and the folder follows when git can fast-forward it. [security](../pages/security.md), "Local landing: the merge
queue", drops the old checkout rules and the two file carve-outs and describes the landing target, the fast-forward
only push and the best-effort follow instead.

Review round 1: with push off the fast-forward of the checkout of main is the landing itself, so the push-off text of
the confirmation and the security page now say what still holds there: an uncommitted change to a file the work
changes holds that agent (`blocked_uncommitted`), a merge, rebase, revert or cherry-pick in progress where main is
checked out holds the whole queue (`main_dirty`). The "folder follows, best effort" wording is now push-on only.
