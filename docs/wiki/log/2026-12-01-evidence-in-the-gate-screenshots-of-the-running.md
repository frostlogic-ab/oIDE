## [2026-12-01] build | Evidence in the gate: screenshots of the running app

Agents can now see what they built, and so can the person and the reviewer. oIDE's MCP server gains
`capture_page { url, width?, height?, fullPage?, caption? }` (desktop only; not listed in web mode):
main renders a loopback page of the agent's dev server in a hidden, offscreen, sandboxed window with
its own in-memory session (no shared cookies or storage, every permission denied, downloads cancelled,
no window.open, a CSP sandbox against dialogs, frames on the first origin, other requests on loopback,
navigation off the first origin cut off), stores the PNG under `<app-data>/agents/<id>/evidence/`
(never the worktree) and returns the evidence id and the image. At most 20 per turn; it asks in the
modes that ask ("Capture <url>"). `submit_for_review` takes `evidence: [{ id, caption }]` (at most 10;
main refuses ids the agent did not capture). Review shows an Evidence block under the checks (thumbnails
with captions, a click opens the image large) and the Wall tile says "3 screenshots"; IPC
`review.evidence`. The reviewer agent gets the images on its first message, captions as data, and the
rubric line "Do the screenshots show what the goal asks for?". The oIDE contract asks for screenshots
when the task changes what a user sees and a local dev server can run.

Telemetry: `page_captured { outcome }`, `review_agent_run.evidence`. New ADR
[0037](../../adr/0037-evidence-screenshots-of-the-running-app.md). Pages:
[verification](../pages/verification.md), [mcp-server](../pages/mcp-server.md),
[security](../pages/security.md), [screen-review](../pages/screen-review.md),
[telemetry](../pages/telemetry.md), [testing](../pages/testing.md) (fake-claude `capture-evidence`);
site guide `worktrees-and-review.md`.
