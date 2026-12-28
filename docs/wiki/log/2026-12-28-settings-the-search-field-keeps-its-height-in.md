## [2026-12-28] build | Settings: the search field keeps its height in a low window

With a mouse at 1280 × 800 the list of Settings is taller than its column, and the search field shrank from 34px to 18px to
make room. It now has `shrink-0`, so only the column scrolls. `phone-settings.spec.ts` measures the field at 1280 × 800 too.
No telemetry: a layout fix answers no product question. Page: [screen-settings](../pages/screen-settings.md).
