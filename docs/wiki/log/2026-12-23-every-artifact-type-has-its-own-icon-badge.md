## [2026-12-23] build | Every artifact type has its own icon badge in the Artifacts grid

Only a research record had a type badge in the Artifacts grid; the other types were plain gray text. `ArtifactKindBadge`
now draws all five with the kit's `Badge`, keyed by `kindTabOf`: Design (`frame`, pink), Doc (`file`, neutral), Research
(`research`, accent, as before), Whiteboard (new `whiteboard` icon, violet) and Board (`board`, brown). It replaces
`ResearchBadge`.

No type uses a status colour, since the same card can show "Unsaved" in amber or a live agent in green. Pink and brown
were board-only hues; they are now tokens (`pink`, `pink-line`, `brown`, `brown-line`) and `Badge` tones. Orange stays
board-only. The type tabs, the details pane, the open view and the Wall's Artifacts panel keep their text. No telemetry
change: nothing new to do or measure. The contrast test reads `tokens.css` itself (`?raw`, let through in `vitest.config.ts`).

Pages: [design-system](../pages/design-system.md), [screen-artifacts](../pages/screen-artifacts.md),
[testing](../pages/testing.md).
