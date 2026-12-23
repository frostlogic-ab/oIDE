## [2026-12-23] build | Large tool answers to the orchestrator are cut, and result_read reads the rest

A tool answer stays in the orchestrator's conversation for good, and `oide_invoke` could answer 100 000 characters. Every oIDE
tool answer to it is now at most 12 000 characters (`packages/mcp-server/src/result-limit.ts`, applied once in `server.ts`):
cut in its own JSON shape, with ids, titles and outcomes kept longest because the panel names its lines from them. Other
agents get their answers whole, and `permission_prompt` is never cut, since the CLI runs the input it holds.

The new `result_read { id, path?, offset?, limit? }` reads a part of the whole answer, which main keeps in memory only (the
newest 20, at most 5 MB) and forgets when the orchestrator stops. Its `oide-lookup` subagent has it too, as its answers come
over the same connection and are cut as well. No telemetry change.

Pages: [mcp-server](../pages/mcp-server.md), [orchestrator](../pages/orchestrator.md).
