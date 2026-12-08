## [2026-12-08] build | Start a design from a reference: screenshots, a sketch or a whiteboard

A new design no longer has to start as an empty page that the person then describes in the Agent panel.
New artifact › Create with Kind Design has an optional **Start from**: Describe it, plus images pasted,
dropped, added (Add image) or drawn (Sketch, surface `new_artifact`). With any of them, Create makes the
design and starts its agent with a brief and the images (`startDesign.ts`), then opens the design on its
Agent panel. A whiteboard's More actions has **Turn into a design…**: a design in the same project and
location, titled "<whiteboard> design", whose agent gets the saved whiteboard as a PNG (Excalidraw
`exportToBlob`, `whiteboardPng.ts`) and its id to read the text from, treating it as a wireframe.
`artifacts.create` takes an optional `from` for telemetry only: `artifact_created` gains
`from: blank | reference | sketch | whiteboard`. Pages: [screen-artifacts](../pages/screen-artifacts.md)
(New artifact dialog, Open, data flow, tests), [telemetry](../pages/telemetry.md).
