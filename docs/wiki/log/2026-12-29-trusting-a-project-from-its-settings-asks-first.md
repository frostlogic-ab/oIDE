## [2026-12-29] build | Trusting a project from its settings asks first

Ticking Trusted in Settings › Projects saved at once, while opening a folder explained what trust allows and asked. Both
now show the same native question: `projects.trust` takes `ask: true`, which the window sends when trust goes on, and
"Not now" is `declined`, so the box stays off without an error. The renderer's side is one hook, `useSetTrust`, for the
project setup list to use too. The orchestrator is refused `ask`: its countdown is the question already. No telemetry
event: the question of a first open has none either. See [security](../pages/security.md#workspace-trust),
[screen-settings](../pages/screen-settings.md#project-panels) and [protocol](../pages/protocol.md).
