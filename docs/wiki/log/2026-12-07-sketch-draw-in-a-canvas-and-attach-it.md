## [2026-12-07] build | Sketch: draw in a canvas and attach it as an image

**Sketch** (pencil) now sits next to Attach file in every prompt input that has Attach: the artifact Agent
panel, Focus's composer, the Wall reply, Spawn's context row and Plan with an agent. It opens Excalidraw in a
large dialog (lazy chunk; Excalidraw stays lazy); **Attach sketch** exports a PNG on white, at most 2000 px
and within the 5 MB image limit, and adds it like a pasted screenshot. The scene stays in memory next to the
attachment so **Edit sketch** can reopen it; nothing is saved. Esc or Cancel with a drawing asks first; the
scrim never closes it. The whiteboard's Excalidraw theme moved to `excalidraw-theme.css`, shared by both.
New telemetry: `sketch_attached`, `sketch_discarded`.

Pages: [screen-artifacts](../pages/screen-artifacts.md#sketch), [screen-focus](../pages/screen-focus.md),
[screen-spawn](../pages/screen-spawn.md), [screen-wall](../pages/screen-wall.md),
[telemetry](../pages/telemetry.md).
