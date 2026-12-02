## [2026-12-02] build | Card comments: one line per re-verify after a main merge

Cards filled up with full "Ready for review" summaries that only said "merged main, resolved two table
rows, still Verified" ("A budget per card" had 8 of 10), each one also a Ready notice. Now a gate that ends
Verified on work whose only change since it was last Verified is main merged in (conflicts resolved or
not, the branch's own added and removed lines the same: `mergedInOnly` in `@oide/git`) records
`AgentVerification.mergedIn`, sends no Ready notice (`quietGateEnd`), and its card gets one line: "Main
merged in (9f5b307), 2 conflicts in docs resolved · Verified again · checks 4/4". Full summaries stay for
submits that change the feature, review rounds (a send-back is never merge-only) and gate failures. A
re-verify the gate runs on its own also leaves one line now. The card panel pins the newest gate line
above the comments ("Latest gate state", `latestGateComment`). Telemetry: `verification_gate.merge_only`,
`board_card_followed` step `re_verified`.

Pages: [kanban-boards](../pages/kanban-boards.md#cards-follow-their-agents),
[verification](../pages/verification.md#merge-only-re-verify-one-line-no-notice),
[telemetry](../pages/telemetry.md).
