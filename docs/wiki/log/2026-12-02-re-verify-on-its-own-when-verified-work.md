## [2026-12-02] build | Re-verify on its own when Verified work changes

"Changed since verified" was only a label, so the line stopped whenever Verified work changed (main
merged in, a conflict resolved, a person's edit). The verification gate now checks such work again by
itself: when a Verified agent is idle and its worktree fingerprint moved, it starts again from the checks
after 30 seconds of quiet, at most once per fingerprint. A clean merge of main with the branch's diff
against the merge base unchanged (`onlyBaseMergedIn`, new in `@oide/git`) keeps the reviewer's pass and
runs only the checks ("Reviewed before main was merged in."). Failures go back to the builder as a normal
round. After a restart, a gate that was checking runs its checks again instead of handing over; only steps
that need an agent turn are handed over. Hard rule 6: nothing starts an agent turn on a rate-limited
account. Telemetry `verification_gate` gains `trigger` and `review_kept`.

Pages: [verification](../pages/verification.md#re-verify-on-its-own-when-verified-work),
[telemetry](../pages/telemetry.md); ADR 0036 amendment (2026-12-02).
