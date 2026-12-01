## [2026-12-01] decision | Paths that always need a person

ADR 0033. Some changes never land without a person, whatever the measured checks and the reviewer
agent say: built-in `.oide/**`, `.claude/**`, `.mcp.json`, `.agents/**`, `.github/workflows/**`, a global
list in Settings and a project list in `.oide/config.json` (read from the main checkout; all lists
add-only), plus any change to the `scripts` of a `package.json`. Main checks each submit_for_review and
sets `AgentSummary.needsPerson`; `needsPerson(summary)` is the helper the gate and the landing features
call. The tile says "Needs a person" and counts under Needs you; Review lists what matched and why;
Settings › Permissions edits the lists. The verification gate was not on `main` yet, so its
`needs-person` end state and the `verification_gate` outcome are left for it to add on top of this.

Pages: [human-paths](../pages/human-paths.md) (new), [security](../pages/security.md),
[screen-settings](../pages/screen-settings.md), [storage](../pages/storage.md),
[telemetry](../pages/telemetry.md), [screen-wall](../pages/screen-wall.md),
[screen-review](../pages/screen-review.md).
