## [2026-12-08] ingest | Website design v36: the film hero

The "oIDE Website" design artifact moved from version 29 to 36. In v33 to v35 the hero was
replaced by a film; v36 dropped "· 1.0" from the hero label. `Full.dc.html`, the new `hero.css`,
`site.css` and `canvas.json` are copied to `raw/design/website-2026-12-08/`. What reached the
home page:

- **Hero** (`Landing.vue`): the label "Developer Cowork · open source", the headline "Plan it with
  an agent. Watch the board ship it." and a new lede. The download split button and menu, Star on
  GitHub, the "Free, MIT licensed" line and the self-hosted Product Hunt badge are unchanged, with
  the same `track` events and places.
- **The film**: the `.hx-stage.v-film` stage plays a 10-second loop in an app window: a design
  agent drafts the Invite teammates wireframe, the design becomes six stories on a board, then
  Autopilot takes each card through its agent, the checks, a reviewer agent, a PR and a merge.
  Four chapters with progress bars and a clock run in step; hovering the stage pauses everything.
- **`hero.css`** is the design's file with every selector prefixed with `.hx`, loaded as a second
  scoped style, so its generic class names stay inside the hero. Under reduced motion the stage
  shows the film's last frame (the finished board), pinned by a block at the end of the file.
- **Removed**: the four numbered claims (`.moat`) and the wall screenshot with pins
  (`.hero-shot`), with their `site.css` rules (`.moat*`, `.pin`, `.hero-shot`, `.window`,
  `.needs-you` and its `needs` keyframes); nothing else on the page used them.

Not taken from the design: the Product Hunt badge image from `api.producthunt.com` (the site keeps
its local copies) and Google Fonts (the site self-hosts its fonts). The label changes outside the
hero (Autopilot, Download) are a separate card.

See [docs-site](../pages/docs-site.md).
