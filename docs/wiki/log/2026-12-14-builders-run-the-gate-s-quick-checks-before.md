## [2026-12-14] build | Builders run the gate's quick checks before they submit

A builder was told to leave every gate check to oIDE, so a type error, a lint error or a broken wiki link cost a
whole gate round. `GateCheck` gained `fast?: boolean`: `ChecksService.gateChecksFor` sets it for a check whose
typical duration on the project is at most 60 s (`fastCheckIds`; none without a typical duration yet). The contract
(`gateChecksContract`, for Claude Code, Antigravity and Codex) and "Quality gates must pass" (`gatesTechniqueText`,
`gateAwareTechniques`) list the quick checks apart, to run right before the submit, and leave the rest to oIDE.
No quick check: the text is word for word as before. The gate still runs the whole list after every submit; a
change of `fast` alone tells no working builder anything. No new telemetry: first-pass yield and fix rounds in
Usage › Flow show the effect. Page: [verification](../pages/verification.md#what-the-builder-is-told-the-gate-runs-the-checks-not-the-builder).
