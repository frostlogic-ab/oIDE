## [2026-12-08] build | Insert tools and Assets for designs: frame, text, image, button, blocks

A design's Preview toolbar gets an **Insert** group: Frame (F), Text (T, edited in place at once),
Image (a file copied into the design as `assets/<name>`, alt text focused), Button, Input and Divider,
each added at the selection (inside it when it can hold elements, else after it; at the end of the
page with nothing selected). The Design panel gets **Image** (alt text, Replace…) and **Make a block**
(`data-oide-block`), and the Layers panel an **Assets** tab: the design's blocks from any page, with
thumbnails, and its images, inserted with Enter or dropped on the preview. See
[screen-artifacts.md › Insert and Assets](../pages/screen-artifacts.md#insert-and-assets).

`artifacts.applyDesignEdits` gains `insert` (a fixed template compared exactly in main, or a block's
own source copied by main; any other HTML is refused), `image` and `block`, and takes new images as
`assets` (renamed when taken, referenced relative to the page, written only when an applied edit uses
them); `artifacts.designAssets` lists blocks and images, and `?oide-block=<name>` serves a page showing
only that block for thumbnails ([artifacts.md › Direct edits](../pages/artifacts.md#direct-edits)).
React designs take templates into an element with static children; the rest is a request for the
agent. ADR 0046 has an amendment for the rule that the renderer never supplies markup. Telemetry:
`design_insert`, and section `insert` on `design_edit` ([telemetry.md](../pages/telemetry.md)).

Review round 1: Assets › Images inserts every image it lists (an Image insert and Replace take any
image file of the version, not only `assets/`); a block inside a copied block loses its mark; a block
copied to a page in another folder gets its relative URLs rebased.
