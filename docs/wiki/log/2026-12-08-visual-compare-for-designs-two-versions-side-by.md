## [2026-12-08] build | Visual compare for designs: two versions side by side or overlaid

A design's Compare was only a Monaco text diff, so a visual change (spacing, colours, a moved section)
meant reading CSS. Compare now has a **Visual | Code** switch for designs and opens on Visual: the
From and To versions as two live frames on their read-only versioned preview URLs (ADR 0048), side by
side or overlaid with a draggable divider (← / → move it 5%), labelled with who wrote each version,
laid out at the Preview's Size, with synced scroll through new picker messages (`oide-scroll-sync`,
`oide-scroll`, `oide-scroll-to`; `PreviewScroll` in `@oide/protocol`). "Your unsaved changes" stays
in Code only (Visual compares saved versions). Every Compare click (History, banners, a conversation's
"Wrote v12–v15") opens Compare afresh, so a design's opens on Visual. Docs and whiteboards keep the
diff. New event `artifact_compare_opened` (`view`, `kind`).

Pages: [screen-artifacts](../pages/screen-artifacts.md) (Compare, Data flow, Tests),
[artifacts](../pages/artifacts.md) (picker), [telemetry](../pages/telemetry.md).
