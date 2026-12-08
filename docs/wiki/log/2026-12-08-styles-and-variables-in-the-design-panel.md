## [2026-12-08] build | Styles and variables in the Design panel

With nothing selected, the Design panel (Preview › Select) shows the design's **Styles**: the custom
properties on `:root`, the colours written out in its HTML, CSS and JSX grouped by hex with usage
counts, the colours its Design rules name that it does not use yet, text style combinations, spacing
and radii. Editing a variable shows at once in the preview frame (new picker message `oide-set-vars`,
sent again on every page the frame loads) and Save writes every file that declares it as one version
(`artifacts.writeFiles` with `baseVersion`). **Make a variable** turns a colour into `--name` after a
preview of the uses and files it changes: declared once in the main stylesheet (or per page without
one) and every counted use replaced; a Tailwind React design asks its agent instead (Feedback tray).
A variable whose value differs from the rules is flagged, and Fill and Text name the matching
variable and text style first. The scanning and rewriting are pure helpers in the Artifacts
`model.ts`. No new IPC; telemetry `design_styles_action` (edit_var, make_var).

Pages: [screen-artifacts](../pages/screen-artifacts.md) (Styles and variables, tests),
[artifacts](../pages/artifacts.md) (the picker's `oide-set-vars`), [telemetry](../pages/telemetry.md).
