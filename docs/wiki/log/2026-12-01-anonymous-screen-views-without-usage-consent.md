## [2026-12-01] decision | Anonymous screen views without usage consent

The product owner wants Umami's count of users online to include people who have not agreed to usage
analytics. Amended ADR 0011: while usage analytics is off (not answered, "No thanks", or switched
off), main still sends each screen view as a bare pageview with a random per-run id (memory only, never
the install id), and nothing else: no events, session data, web vitals or cache token. `DO_NOT_TRACK`,
`OIDE_TELEMETRY=0`, tests and compiled-out builds still send nothing. The first-run question, Settings ›
Privacy, PRIVACY.md and the docs site say so. Pages: [telemetry](../pages/telemetry.md),
[screen-settings](../pages/screen-settings.md).
