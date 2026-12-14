## [2026-12-14] build | Artifacts agent panel: composer tools on a row under the prompt

In the narrow Artifacts agent panel the prompt shared its row with Attach file, Sketch, Attach artifact and Send,
so typed text wrapped after a few words. `Composer`'s `compact` layout now gives the textarea the full width and
puts the four controls on a "Message tools" row beneath it, Send at the right end. Focus's wide composer keeps its
single row. Tests: `Composer.test.tsx` (compact vs Focus layout), `AgentPanel.test.tsx` (the panel's tool row).
Page: [screen-artifacts](../pages/screen-artifacts.md).
