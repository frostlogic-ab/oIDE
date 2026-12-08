## [2026-12-07] build | Select tool and Design panel on design previews

A design's Preview toolbar has a tool switch, **Select (V) | Comment (C)**: Select inspects an element
(size, layout, box model, type, colours, stroke, radius, shadow, opacity) in a new read-only Design
panel, measures between two elements with Alt (Figma redlines), moves through the tree with Enter /
Shift+Enter / Tab, and copies the selection as CSS or Tailwind classes. The preview picker
(`PICKER_SOURCE`) gained `oide-select-mode` / `oide-select-nav` in and `oide-selected`, `oide-measure`,
`oide-measure-end`, `oide-tool` out, all parsed with `PreviewPickerMessage`. New telemetry event
`design_select_used`. Updated [screen-artifacts](../pages/screen-artifacts.md),
[artifacts](../pages/artifacts.md) and [telemetry](../pages/telemetry.md).
