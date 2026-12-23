## [2026-12-23] ingest | Website design v42: the voice hero and the tour film

The "oIDE Website" design artifact is at version 42, which opens with the orchestrator. `Full.dc.html`,
`site.css`, `hero.css`, the new `voice.css` and `canvas.json` are copied to `raw/design/website-2026-12-23/`.
What reached the home page in this change (the hero and the tour only):

- **Hero** (`#voice`, new `voice.css`): the headline "Orchestrate with voice", a new lede, the same
  download call to action, and the app's orchestrator circle with a caption for each of its four looks in
  one 16-second loop. Three facts sit below. It is a dark stage in both themes, with the dark Product
  Hunt badge in light mode too.
- **Tour** (`#tour`): the plan-to-merge film moved down one section, unchanged, under its own heading.
- **Site addition**: the circle and its captions pause off-screen, in a hidden tab and from a Pause/Play
  button (new `hero-voice` click event). Reduced motion shows the still Ready look without the button.
- **Removed**: the `.hero-row` rules and `.hx h1 span`, which nothing uses any more.

Not taken from the design, as before: the live Product Hunt badge and Google Fonts. The header links and
the sections below the tour are separate cards.

See [docs-site](../pages/docs-site.md).
