# ADR 0046: Direct design editing through a source map

- Status: accepted
- Date: 2026-12-07
- Departs from: the build brief's artifact model, where agents change an artifact and the user only
  comments on it (ADR 0017: artifact agents edit one artifact over MCP). Builds on ADR 0013 (React
  designs run in a bundled offline runtime), ADR 0014 (multi-file previews) and ADR 0004 (versions as
  numbered snapshots).

## Context
The Design panel will let a person change a design directly: a colour, a font size, padding, a
section's order. If oIDE only told the agent ("make this heading red"), every small change would cost
a model turn, take seconds and could change more than asked. If the preview changed only in the
frame, the agent, History and Compare would not see it. So a direct edit must be written into the
design's own files, as a new version like any other.

Writing a file needs to know exactly which part of it to change. The preview is the served page, not
the file: the browser has re-parsed it (an omitted `<body>` appears), and a React design is compiled
JSX, so the DOM has no link back to the source. Finding the element again by CSS selector is a guess
that breaks on repeated structure and does not work for JSX at all.

## Decision
- **Every element in a preview carries its source.** For HTML pages, main parses the copy it serves
  with **parse5** (MIT, the WHATWG parser jsdom uses; already in the lockfile through jsdom; bundled
  into main) with `sourceCodeLocationInfo`, and adds `data-oide-src="<path>:<offset>"` to every start
  tag written in the file. The stored file is never touched. Pages over 2 MB are served without the map
  (parsing them would hold up main), and the picker says so (`map: 'too-large'`), so the panel can
  explain why editing is off.
- **React designs** compile with Sucrase `production: false`, so JSX calls `jsxDEV` with the
  element's line. Sucrase 3 writes no column, so the runtime adds it from Sucrase's own tokenizer (no
  second parser in the bundle; the runtime grew by about 1.8 kB), in the order Sucrase writes its
  source objects (an element with a `key` after a prop spread goes through `createElement`, whose
  source comes before its children's). When they do not line up, no element is mapped rather than one
  wrongly. The runtime's own `react/jsx-dev-runtime` and `react.createElement` give host elements
  `data-oide-src="<entry>:<line>:<column>"` and otherwise hand every element to React's production
  `jsx` / `createElement`. Components get none. Elements made in a loop share
  one source, and the picker reports how many (`instances`), because an edit there changes them all.
- **Pictures carry no map.** Grid thumbnails (and captures of a design) load the preview with
  `?oide-map=off`. Selectors for comment pins and copied CSS never use the attribute.
- **Main resolves and writes; the frame only points.** `src` comes from untrusted page code, so main
  treats it as a hint: `locateSource(fileText, src)` must find a start tag at that exact place in the
  current file text, or the edit is refused (the file changed: pick again). The file's extension
  decides the reference's form, and a JSX tag's end comes from Sucrase's tokenizer (in main too), so
  a reference never resolves to the wrong place. Edits are small rewrites of
  that tag (attributes, inline style, text), saved as a new version through the artifact store, so
  History, Compare and the agent's next read all see them.
- **What stays agent-only:** anything that is not a local change to one element in one file:
  restructuring components, logic and state, adding pages, data, responsive rules spread across
  stylesheets, and anything in a page served without the map. The panel hands these to the agent as a
  comment, as it does today.

## Consequences
- oIDE now writes design source itself for the first time. That is a second writer next to the agent,
  so direct edits (built on this map by the Design panel) must take the same version check as agents: a
  write against a version you have not read is refused. This ADR adds the map and `locateSource`; no
  edit is written yet.
- One more dependency in main (parse5, plus its `entities` dependency), and main now bundles Sucrase's parser for `locateSource`. Serving an HTML preview parses
  it once per request, in main: a typical design page (under 200 KB) takes a few milliseconds, and a
  dense page at the 2 MB bound (about 120,000 elements) took about 220 ms on a developer laptop. If
  that shows up, cache the mapped copy per version or lower the bound.
- Offsets are only valid for the version that was served. An edit against an older version must be
  picked again; `locateSource` returns nothing rather than a wrong place.
- React elements made by a component the design does not define (a lucide icon's `<svg>`) have no
  source and cannot be edited directly.

## Amendment 2026-12-08: the first writer

The Design panel's direct edits now write through this map: `artifacts.applyDesignEdits`
(`services/design-edits.ts`, [artifacts.md](../wiki/pages/artifacts.md#direct-edits)) finds each element
by its start-tag offset in the files of the version the edits were made on, merges `style`
declarations into its `style` attribute, replaces a text-only element's text or sets one of a few text
attributes, and writes one version. It takes the version check this ADR asked for: `conflict` when the
artifact moved on, unless the user chose Keep mine in the conflict banner (`over`: the edited files of
their version are written on top). Only HTML pages are written; a React reference is refused, and the
panel turns those changes into a request for the agent until React designs get their own card.

## Amendment 2026-12-08: React designs, in their own language

React references are written too (`services/design-edits-jsx.ts`): main finds the JSX element at the
reference's line and column with Sucrase's tokenizer (the same one the runtime compiles with) and edits
it as its author would. A declaration becomes the Tailwind utility of its group when the element's
`className` is a string (the unprefixed class is replaced; `md:`, `hover:` and other variants are never
touched; off-scale values become arbitrary ones), because inline styles would fight the classes and
leave code nobody writes by hand; otherwise it goes into the `style={{ … }}` object. Text written as
code (`{title}`) and a `className` written as code are never rewritten: main refuses them as
`expression` and the panel keeps them as a request for the agent. Tailwind's scales are v4's default
theme, which the preview's `@tailwindcss/browser` uses; a design with its own theme gets the default
names or arbitrary values.

## Amendment 2026-12-08: inserting elements, only from fixed templates and blocks

The Insert tools and Assets add elements through the same writer (`insert`, `image` and `block` edits;
[artifacts.md](../wiki/pages/artifacts.md#direct-edits)). Adding an element is still a local change to
one place in one file, so it stays a direct edit rather than an agent request, under one rule: **the
renderer never supplies markup.** An `insert` carries either one of a few fixed templates, compared
exactly in main (a frame, a text, a button, a field, a divider, an image of the design with its alt
text), or a reference to a block, an element the design already marks `data-oide-block`, which main
copies from the file itself. Anything else is refused. Pictures picked from disk are written as
`assets/<name>` in the same version as the edits that use them (renamed when the name is taken), never
outside the artifact. React designs take the templates' JSX forms only into an element whose children
are static; the rest stays with the agent.
