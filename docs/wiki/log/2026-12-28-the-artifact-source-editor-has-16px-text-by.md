## [2026-12-28] build | The artifact source editor has 16px text by touch

The source editor of docs and designs had 12.5px text, and an iPhone zooms the page when such a field gets the focus. By touch it
now has the 16px of the Files editor: `textSize` in `monaco/setup.ts`, split from `windowOptions`, so wrapping and folding stay as
they were. With a mouse nothing changes. Checked in Chromium with touch, not on a real iPhone. Pages:
[artifacts](../pages/screen-artifacts.md#an-open-artifact-on-a-phone), [files](../pages/screen-files.md#an-open-file-on-a-phone),
[phone](../pages/phone.md). No telemetry: a text size answers no product question.
