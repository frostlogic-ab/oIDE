# ADR 0047: Figma links retrieved by agents

- Status: accepted
- Date: 2026-12-08
- Departs from: build brief, "Artifacts integration" (imports come from claude.ai only). Extends
  ADR 0014 (linked artifacts are retrieved by agents) to a second source.

## Context
Many teams keep their designs in Figma, and New artifact › Import only accepted claude.ai links.
oIDE must not call the Figma REST API or hold a Figma token: that would be oIDE's own integration,
with credentials oIDE stores, outside the user's CLI. The user's own `claude` CLI can already read a
Figma frame when the user has connected Figma's MCP server (the Figma connector): it gives an agent
the frame's structure (design context), its variables and a screenshot.

## Decision
1. **A Figma frame link is a design link.** `classifyDesignLink` (protocol) accepts claude.ai links
   as before plus `https://www.figma.com/design/<key>/…?node-id=…` and `/file/<key>/…`, on Figma's
   own host only (`www.figma.com`, `figma.com`; look-alikes refused), with no user name or password.
   A link without `node-id` (a whole file) is refused with "Copy a link to a frame: right-click it ›
   Copy link."
2. **The same retrieval as ADR 0014, with a Figma goal.** `figmaRetrievalGoal` tells the agent to
   use only the Figma tools of its connectors (design context, variables, screenshot), write a
   faithful HTML page (React when the artifact is already a React design, or, before its first
   retrieval, when the title the user gave asks for React) with its assets, add the frame's
   screenshot as `reference.png` and the variables as `tokens.md`, and hand the files over with
   `artifact_retrieval_add_files` / `artifact_retrieval_finish`. With no Figma tool it finishes not
   ok with "Connect the Figma connector in Claude Code, then Retry."
   Figma's MCP servers give images as URLs (`http://localhost:3845/assets/…` from the desktop app,
   asset URLs from the remote server) or as an image the model can only see. So the agent may
   download **exactly the image and asset URLs a Figma tool returned to it** into its working folder
   and hand them over with `fromFile`; no other HTTP request, never the Figma link itself, the REST
   API or a token. It never types out base64 for an image it was only shown. When the screenshot
   tool returns the image inline, Claude Code saves it to a file and names it in the tool result
   (`[Image: source: <path>]`); the agent copies that file into its working folder as `reference.png`.
3. **Main checks what a Figma retrieval hands over.** Every import path (`importLink`, Files with a
   Came from link, pasted code with a link) refuses another kind than design for a Figma link
   (`wrong_kind`). `finish` refuses, as a tool error to the agent (the retrieval keeps going), an ok
   finish with another kind than design or with a `reference.png` that is not a PNG file (its first
   eight bytes). A missing `reference.png` is not refused: the design is still made, and its version
   note says "without the frame's screenshot (no reference.png)".
4. oIDE never calls the Figma API, never opens the link itself and never reads a Figma token. The
   only Figma URL oIDE handles is the link the user pasted: **Open in Figma** opens it in the system
   browser (`www.figma.com` is on the external-link allow-list), **Update** retrieves it again.

## Consequences
- Importing a frame works only when the user connected Figma in Claude Code; otherwise the artifact
  shows the agent's reason with Retry, as for any failed retrieval.
- If neither a Figma tool nor Claude Code gives the agent the screenshot as a file, the import still
  makes the design, without `reference.png`, and History says so. The downloads go to the Figma
  server's own asset URLs, which the agent's permission prompts show the user like any command.
- The result is the agent's rendition of the frame, not Figma's own export: `reference.png` sits
  next to it so the user (and later agents) can compare.
- Each retrieval spends plan usage like any agent run, and Figma's own MCP rate limits apply.
- `artifact_retrieval_started` gains `source: 'claude' | 'figma'` (ADR 0011 catalogue).

## Amendment (2026-12-09): the Figma connector is checked before Retrieve starts an agent

Without a Figma connector the user learned it only after an agent run failed ("Connect the Figma
connector in Claude Code, then Retry"), having spent a queue slot and plan usage on it.

- New artifact asks main (`artifacts.figmaConnector { projectId?, refresh? }`) as soon as a Figma frame
  link is in the field. Main runs the user's own `claude mcp list`: the CLI's own command, which reads
  its own MCP config (claude.ai connectors, plugins, user and local servers) and checks each server's
  health. No model call; oIDE reads no MCP config or credential file itself and keeps nothing of the
  output but the Figma server's state and name. Agent env allow-list, as for agents.
- It runs in the project's folder only when the project is trusted (its local and project servers then
  count, as for its agents); else in the home folder, so the check never starts an untrusted project's
  `.mcp.json` servers.
- A Figma server is one named for Figma, one on `figma.com`, or the Figma desktop app's local server
  (`127.0.0.1:3845`). States: `connected`, `needs-auth` (added but not signed in), `failed` (did not
  answer), `missing`, `unknown` (the CLI could not tell). The answer is kept two minutes per folder.
- `needs-auth`, `failed` and `missing` hold Retrieve with the fix inline (claude.ai › Settings ›
  Connectors, or `claude mcp add --transport http figma https://mcp.figma.com/mcp`, then `/mcp` to sign
  in; Check again). **Retrieve anyway** goes on, since a server under another name can still work;
  `unknown` never blocks. Sign-in stays in the CLI (`/mcp`), never in oIDE.
- The agent's own fallback (finish not ok with "Connect the Figma connector…") stays for Update and
  Retry, which do not check, and for a connector that stops working mid-run.
- Telemetry `figma_connector_checked { state, refresh }` (ADR 0011 catalogue).
