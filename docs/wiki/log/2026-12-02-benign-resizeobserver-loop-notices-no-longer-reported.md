## [2026-12-02] build | Benign ResizeObserver loop notices no longer reported

Umami error reports were filling with "ResizeObserver loop completed with undelivered notifications"
from `/focus`. Chromium raises it on `window.onerror` whenever a ResizeObserver callback changes layout
(the Focus transcript's virtualized rows, terminals fitting); it is not a bug and has no stack. The
renderer reporter now drops it (`lib/benignErrors.ts`). See [telemetry](../pages/telemetry.md#errors).
