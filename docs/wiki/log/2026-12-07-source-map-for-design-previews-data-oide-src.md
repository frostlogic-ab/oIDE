## [2026-12-07] build | Source map for design previews (data-oide-src)

Every element in a design preview now says where it comes from, the groundwork for direct edits in the
Design panel. HTML pages main serves get `data-oide-src="<path>:<offset>"` on each start tag written in
the file (parse5 with source locations, the served copy only; pages over 2 MB get no map). React
designs compile with Sucrase `production: false`. The runtime's own `react/jsx-dev-runtime` gives
host elements `data-oide-src="<entry>:<line>:<column>"`, with columns from Sucrase's tokenizer
(Sucrase 3 writes lines only), including elements Sucrase compiles to `createElement` (a key after a prop spread). The runtime bundle grew by 1.8 kB. The picker reports `src`,
`instances` and whether the page is mapped. Grid thumbnails load `?oide-map=off`. `locateSource`
turns a reference back into the start tag's range. [ADR 0046](../../adr/0046-direct-design-editing-through-a-source-map.md);
page: [artifacts](../pages/artifacts.md). No telemetry: nothing a person does changes yet. The edit
card that uses the map is where "direct edit made" belongs.
