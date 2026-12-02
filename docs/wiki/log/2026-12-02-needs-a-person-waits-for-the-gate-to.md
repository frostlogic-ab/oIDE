## [2026-12-02] build | Needs a person waits for the gate to finish

Autopilot work that touched paths that always need a person showed the amber "Needs a person" badge
on its Wall tile while the verification gate was still checking it, next to "Verifying" and the
"Checking" gate badge. Nothing waited on the person yet, and the Needs you count already left those
agents out. The tile now uses the store's `needsAPerson` selector, which skips agents the gate is
checking or reviewing. Main's app icon badge (`AgentsService.updateAttention`) follows the same rule.
The badge shows once the gate ends `needs-person`. Pages: [screen-wall](../pages/screen-wall.md),
[human-paths](../pages/human-paths.md).
