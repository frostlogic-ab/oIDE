---
id: design
title: Designs (HTML or React)
summary: A design artifact made of HTML or React pages that its design agent builds, previews offline and can export, ready to plan into cards.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.create, artifacts.list, artifacts.get, artifacts.startAgent, artifacts.designRules, artifacts.setDesignRules, artifacts.designRulesOptions, artifacts.writeDesignRules, artifacts.previewUrl, artifacts.export, artifacts.designCards]
tools: [artifact_agent_start, agent_send, agent_read, artifacts_create, artifacts_read, artifacts_write, oide_invoke]
stations: []
guide: [screens/artifacts.md]
---

# Designs (HTML or React)

## What it is
A design is an artifact of HTML, SVG or React pages (one entry page plus any pages, styles and images), previewed
in a sandboxed frame with no network access; React runs on a runtime bundled with oIDE. Its design agent builds and
changes it, and on the desktop screenshots its own pages at desktop width and at 390px to check its work. A design
can hold variations side by side (pages under a variants folder) that the person compares and picks from. It is best
for showing what a screen should look like before code is written, and for giving builders something concrete to
build to.

## When not to use it
- A rough layout to think with: a whiteboard is quicker; it can be turned into a design later.
- Words only (a spec, a brief): a doc.
- Changing the product itself: start a builder agent or plan cards; a design never edits the project's code.
- One small text change: `artifacts_write` with an edit instead of a new agent turn.

## Needs and produces
Needs a project for its agent (the agent reads that project's code read-only). Can start blank, from a description,
screenshots or a sketch, from a doc as its brief, from a whiteboard, or from an imported claude.ai or Figma link.
Produces versioned pages. Design rules (a doc or a project file) keep colours, type and spacing consistent; the agent
reads them first.

## Feeds and is fed by
A doc can be its brief or its rules; research and whiteboards can hand over into a new design. A design feeds plan
the build (cards that link it), design comments (pinned feedback), video export, and builders, who get a linked
design as context. Cards that link it show under "On cards".

## Cost
The design agent takes no Max running slot but uses plan quota on every turn; one design has at most three live
conversations. Exports run locally. A video export is a separate Wall agent that does take a slot.

## How to drive it
- `artifacts.create` with kind design: a new design (project, repo or Personal).
- `artifacts.startAgent` (or `artifact_agent_start`): start a design conversation; `agent_send` to ask for changes or
  variations, `agent_read` to see what it did.
- `artifacts.designRules`, `artifacts.setDesignRules`, `artifacts.designRulesOptions`: see and choose the rules a
  design follows (a doc, a project file, none, or the project's default).
- `artifacts.writeDesignRules`: have an agent write the project's rules into a doc and make it the default.
- `artifacts.previewUrl`: the preview address of a page.
- `artifacts.export`: PNG, PDF, clipboard or a folder of files. All but the clipboard ask the person where to save, in a
  dialog that opens in drive mode only: say what to choose, then run it with mode "drive"; in the background it is
  refused. In a browser a PNG or PDF is downloaded instead, in either mode.
- `artifacts.designCards`: the cards that link the design.
- `artifacts.list`, `artifacts.get`, `artifacts_read`: find and read designs.
