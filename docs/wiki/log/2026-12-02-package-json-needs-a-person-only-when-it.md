## [2026-12-02] decision | package.json needs a person only when it can run code or weaken checks

Two cards ("Flaky tests under load", "ADR numbers") ended "Needs a person" only because they added a
script no check runs, while a dependency change passed. ADR 0035 gains an amendment: a `package.json`
change needs a person when it touches a dependency or package-manager field, a lifecycle script, or a
script the accepted `.oide/checks.json` reaches (followed through other scripts, every `package.json`
of the repo and turbo's `dependsOn`); when the reach cannot be followed every changed script counts,
as before. Lockfiles, `.npmrc`, `pnpm-workspace.yaml`, `turbo.json` and similar files join the
built-in paths. Review says which rule applied ("changes the test:check script used by the Test
check"); telemetry `needs_person_flagged` gains `dependencies`.

Pages: [human-paths](../pages/human-paths.md), [verification](../pages/verification.md),
[security](../pages/security.md), [telemetry](../pages/telemetry.md).
