## [2026-12-07] build | Design agents see what they made: artifact_capture

A design's artifact agent can screenshot its own design with the new MCP tool `artifact_capture
{ page?, width?, height?, fullPage? }` (desktop only; ADR 0041 amendment 2026-12-08). The agent names only a
page path; main takes the artifact from the agent's spec and renders `oide-artifact://<own id>/<page>` in the
thumbnails' hardened hidden window with the artifact's CSP, sharing `capture_page`'s per-turn cap, limits and
evidence folder. The design contract asks it to check changed pages at desktop width and 390px before it ends
its turn; the transcript shows the image under the call (`agents.capture`). `page_captured` gains `source`.
Pages updated: [artifacts](../pages/artifacts.md), [mcp-server](../pages/mcp-server.md),
[telemetry](../pages/telemetry.md), [security](../pages/security.md), [verification](../pages/verification.md).

Review round 1: main's `resolveArtifact` named the kind only for boards, so a design agent's contract never had the
capture line; it now names every kind (integration test on the launch prompt). `e2e/artifact-capture.spec.ts` (new
fake-claude scenario `capture-design`) covers the real hidden window and the Agent panel. One run with the real,
signed-in Claude Code CLI ("make the hero two columns and check it on mobile") called `artifact_capture` at 1280 and
390px without a prompt, and both images showed in the Agent panel. The browser mock's fake capture is gone from normal
runs; `?conversations=design` shows a placeholder labelled MOCK CAPTURE. Pages: [testing](../pages/testing.md),
[artifacts](../pages/artifacts.md).
