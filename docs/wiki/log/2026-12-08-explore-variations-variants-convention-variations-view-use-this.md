## [2026-12-08] build | Explore variations: variants/ convention, Variations view, Use this one

Designers compare directions; until now a design got one page per request. A design's variations are now
pages under `variants/<name>/index.html` (or `variants/<name>.jsx`) beside the untouched entry, described in
`variants/<name>/README.md`; a design's artifact contract explains the convention
([artifacts](../pages/artifacts.md#variations)). The Agent panel's **Explore variations…** fills the composer
with a template the person edits; the Viewer's **Variations** view (only while there are some) shows a grid of
scaled live previews with Use this one (the variant's page over the entry, links rebased, one version noted
"Used variant <name>"), Comment (Preview on its page) and Discard, then Discard the others
([screen-artifacts](../pages/screen-artifacts.md#variations)). Main generates a React variation's preview page
at `variants/<name>.jsx.html`. New event `artifact_variants` ([telemetry](../pages/telemetry.md)).
