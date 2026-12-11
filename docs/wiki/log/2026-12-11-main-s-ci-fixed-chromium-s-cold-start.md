## [2026-12-11] build | Main's CI fixed: Chromium's cold start used up the export's 30 s

CI on `dde0aaf` failed on two tests that its merge (tests and docs only) did not touch:

- **Ubuntu, `design-render.test.ts`**: "The design did not load and render within 30 seconds". The first Chromium
  start on a runner is cold: that first test took 12–28 s in the seven runs before, and Chromium was still writing
  start-up lines 26 s in when this one failed. The limit covered the start too. `design-render.ts` now gives Chromium
  60 s to start and then the design its 30 s ([web-mode](../pages/web-mode.md#design-export)). With a Chromium that
  starts after 35 s, the old code fails with CI's message and the new code renders. The test is unchanged.
- **Windows, M2 soak**: the same time-out as on `62ba6d3`, put down to the same cause, the MCP server's idle timeout
  ([log](2026-12-10-main-s-ci-fixed-the-mcp-server-dropped.md)). That fix had not reached `main` yet; its branch is
  merged into this one unchanged.
