---
id: whiteboard
title: Whiteboards (Excalidraw)
summary: An Excalidraw whiteboard artifact for rough layouts, flows and diagrams that people draw and agents can edit, later turned into a design.
areas: [artifacts]
screens: [artifacts]
commands: [artifacts.create, artifacts.get, artifacts.save, artifacts.startAgent]
tools: [artifacts_create, artifacts_read, artifacts_write, artifact_agent_start, agent_send, agent_read, oide_invoke]
stations: []
guide: [screens/artifacts.md]
---

# Whiteboards (Excalidraw)

## What it is
A whiteboard is an artifact whose entry is an Excalidraw scene (a JSON file), edited in the embedded Excalidraw editor
and shown read-only as a drawing in the library. Every save is a version with History and Compare (a diff of the
JSON). It is best for thinking with shapes: a wireframe, a user flow, an architecture sketch, something the person
wants to keep and come back to. Its agent can change it too, writing the scene JSON directly; ask it in words.

## When not to use it
- A throwaway drawing for one message: the Sketch button next to Attach (Agent panel, Focus, Spawn, Plan with an
  agent) attaches a drawing as an image and keeps nothing.
- A screen that should look real, or be exported or turned into a video: a design.
- Text: a doc.
- Pinned feedback: whiteboards have no comment tool and no image export.

## Needs and produces
Needs nothing to create; a project for its agent and for the repository location. Produces a versioned Excalidraw
scene. "Turn into a design…" (the whiteboard's More actions, a click by the person) makes a design in the same
project and location, titled after the whiteboard, and starts its agent with the saved whiteboard as a PNG and a
brief to treat it as a wireframe; it needs a saved, non-empty whiteboard and a project.

## Feeds and is fed by
Feeds a design (Turn into a design, or a design agent given the whiteboard as context). A card can link a whiteboard
the way it links a design, so the builder gets it as context, and the whiteboard lists those cards under "On cards".
Plan with an agent can take it as context.

## Cost
Drawing costs nothing. Its agent takes no Max running slot but uses plan quota; at most three live conversations per
whiteboard.

## How to drive it
- `artifacts.create` with kind whiteboard: a new, empty scene.
- `artifacts.get`, `artifacts_read`: read the scene JSON (to describe it, or to pass its text on).
- `artifacts.save`: a new version from scene JSON; the entry must stay an Excalidraw JSON object.
- `artifacts.startAgent` (or `artifact_agent_start`) and `agent_send`: ask its agent for a change in words.
- To make a design from it without the button: create a design with `artifacts.create` and start its agent with
  `artifacts.startAgent`, giving the whiteboard as context and saying to follow its layout.
