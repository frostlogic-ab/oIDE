## [2026-11-28] build | Image viewer and SVG preview in Files

SVG files in Files now open on their rendered image, like Markdown: Edit puts the source beside the
live image, and the status bar toggle reads "SVG view". The image is drawn through `<img>` from a
`data:` URL, so the SVG's scripts never run and it loads nothing.

Raster images (png, jpg, gif, webp, avif, bmp, ico) no longer say "binary file": they open in an
image viewer (fit, 100%, zoom, checkerboard, pixel size and weight) read with the new
`files.readImage`. **Edit image** opens tools beside it: crop (drag or numbers, aspect presets),
resize, convert to PNG / JPEG / WebP / ICO with a quality setting, and Optimize for web (WebP 80%,
at most 1920 px). Encoding runs on a canvas in the renderer. Results are saved as a copy, or replace
the original, through the new `files.writeImage`. Main checks that call: project or worktree roots
only, an image extension, bytes that match it, no overwrite unless asked, and never through a
symlink.

Telemetry: `files_image_opened { format }`, `files_image_edited` (which tools, output format, copy
or replace), and an optional `file` [markdown, svg] on `files_markdown_view`. Added the `image`,
`crop`, `zoom-in` and `zoom-out` icons.

Pages: [screen-files](../pages/screen-files.md), [telemetry](../pages/telemetry.md).
