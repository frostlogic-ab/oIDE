## [2026-12-29] build | The version diff of an artifact has 16px text by touch

Compare's code diff had 12.5px text, and an iPhone may zoom the page when Monaco's field in it gets the focus, read-only or not.
By touch it now has the 16px of the source editor (`textSize` in `monaco/setup.ts`), and it follows a trackpad that comes or goes
while it is open. With a mouse nothing changes. Checked in Chromium with touch, not on a real iPhone. Pages:
[artifacts](../pages/screen-artifacts.md#an-open-artifact-on-a-phone), [files](../pages/screen-files.md#an-open-file-on-a-phone).
No telemetry: a text size answers no product question.
