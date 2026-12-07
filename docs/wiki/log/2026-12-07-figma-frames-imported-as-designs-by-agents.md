## [2026-12-07] decision | Figma frames imported as designs by agents

[ADR 0047](../../adr/0047-figma-links-retrieved-by-agents.md) extends ADR 0014 to Figma. New artifact ›
Import takes "A claude.ai or Figma link": `classifyDesignLink` (protocol) accepts claude.ai links as
before plus Figma frame links (`/design/<key>/…?node-id=…`, `/file/…`) on `www.figma.com` / `figma.com`
only, with no credentials; a link to a whole file is refused with "Copy a link to a frame: right-click
it › Copy link." The retrieval agent gets `figmaRetrievalGoal`: read the frame only with the Figma
tools of its connectors, write a faithful HTML (or React) page with its assets, `reference.png` (the
frame's screenshot) and `tokens.md` (its variables), or finish not ok with "Connect the Figma connector
in Claude Code, then Retry." oIDE never calls the Figma API or reads a Figma token;
`test/no-credentials.test.ts` now also fails on the Figma token header, token env names and API host.
Open in Figma (`www.figma.com` allowed as an exact host) and Update work as for claude.ai.
`artifact_retrieval_started` gains `source: 'claude' | 'figma'`.

Pages: [artifacts](../pages/artifacts.md), [screen-artifacts](../pages/screen-artifacts.md),
[security](../pages/security.md), [telemetry](../pages/telemetry.md).
