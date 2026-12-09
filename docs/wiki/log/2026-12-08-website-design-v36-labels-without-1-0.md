## [2026-12-08] ingest | Website design v36: labels without 1.0

The home page (`Landing.vue`) was built from version 29 of the "oIDE Website" design. Versions 30 to
36 were compared outside the hero (the film hero of v33 to v35 is its own change):

- **Labels**: "Autopilot · new in 1.0" is now "Autopilot" and "Download · 1.0" is now "Download",
  as in v36. No other "1.0" text outside the hero remains in `Landing.vue`.
- **v30**: `style="padding-bottom: 0px"` on the nav has no visible effect on the site (`.nav` has no
  padding in `site.css`), so nothing changed.
- **Screenshots**: none changed. Every file in the design's `shots/` (live folder and the v31, v32
  and v36 snapshots) has the same SHA-256 as its namesake in `docs/site/public/shots/`, so no image
  was copied and no `width`/`height` changed. `wall.jpg` stays in `public/shots/`.

The site's own corrections from the [v29 ingest](2026-12-02-website-design-v29-autopilot-and-codex.md)
are kept: optional reviewer station 04 with its `line-note`, only an agent's or a pull's edit voids
an approval, the Governor's "Claude plan's usage window" and "Pause … holds every board", "Codex's
own approval policy", the "each teammate's Claude plan" compare row, real links and the Teams and
Run on a server footer links.

See [docs-site](../pages/docs-site.md).
