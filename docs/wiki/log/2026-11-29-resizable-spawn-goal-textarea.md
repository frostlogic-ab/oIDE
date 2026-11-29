## [2026-11-29] build | Resizable Spawn goal textarea

TODO: what changed and why. Link the pages it touched as ../pages/<page>.md.
The Spawn dialog goal box can now be dragged taller for long prompts. `TextArea` in `@oide/ui`
gained an opt-in `resizable` prop (`resize-y`, min height of its `rows` lines); the goal box uses it
with a 60vh cap so the dialog footer stays on screen. Pages touched:
[design-system](../pages/design-system.md), [screen-spawn](../pages/screen-spawn.md).
